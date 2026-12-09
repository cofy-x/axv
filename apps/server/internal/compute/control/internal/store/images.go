package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

// ImageChange holds persistent source payload metadata for import-image operations.
type ImageChange struct {
	URL    string `json:"url,omitempty"`
	Upload string `json:"upload,omitempty"`
	Bytes  int64  `json:"bytes,omitempty"`
}

// ImageRequestHash computes the deterministic idempotency hash for an image request.
func ImageRequestHash(req compute.ImageRequest, upload bool) string {
	return Fingerprint(struct {
		Request compute.ImageRequest
		Upload  bool
	}{req, upload})
}

// Catalog reads an entry by id and kind from catalog.
func Catalog[T any](ctx context.Context, q Querier, id, kind string) (T, error) {
	return DecodeRow[T](q.QueryRowContext(ctx, "SELECT data FROM catalog WHERE id=? AND kind=?", id, kind))
}

// WriteCatalog upserts a catalog entry inside tx.
func WriteCatalog(ctx context.Context, tx *sql.Tx, id, kind string, value any, diskGiB int64) error {
	result, err := tx.ExecContext(ctx, `INSERT INTO catalog(id,kind,data,disk_gib) VALUES(?,?,?,?)
ON CONFLICT(id) DO UPDATE SET data=excluded.data,disk_gib=excluded.disk_gib WHERE catalog.kind=excluded.kind`, id, kind, Encode(value), diskGiB)
	if err != nil {
		return err
	}
	if count, checkErr := result.RowsAffected(); checkErr != nil {
		return checkErr
	} else if count != 1 {
		return compute.Problem("configuration_conflict", "The catalog identity belongs to another resource kind.")
	}
	return err
}

func (s *Store) UploadInUse(ctx context.Context, path string) (bool, error) {
	var count int
	err := s.db.QueryRowContext(ctx, "SELECT count(*) FROM catalog WHERE kind='image' AND json_extract(data,'$.uploadPath')=? AND json_extract(data,'$.status')!='deleted'", path).Scan(&count)
	return count != 0, err
}

func (s *Store) Images(ctx context.Context) ([]compute.ImageRecord, error) {
	return RowsJSON[compute.ImageRecord](s.db.QueryContext(ctx, "SELECT data FROM catalog WHERE kind='image' ORDER BY id"))
}

func (s *Store) Image(ctx context.Context, id string) (compute.ImageRecord, error) {
	return Catalog[compute.ImageRecord](ctx, s.db, id, "image")
}

func (s *Store) SeedImages(ctx context.Context, images []compute.Image) error {
	return s.Transaction(ctx, func(tx *sql.Tx) error {
		for _, image := range images {
			existing, err := Catalog[compute.ImageRecord](ctx, tx, image.ID, "image")
			if err == nil {
				if Fingerprint(existing.Image) != Fingerprint(image) || existing.Managed {
					return compute.Problem("configuration_conflict", "Configured image %s changed; register a new immutable image ID instead.", image.ID)
				}
				continue
			}
			if compute.ErrorCode(err) != "not_found" {
				return err
			}
			record := compute.ImageRecord{Image: image, Status: "configured", Revision: 1, Source: "Host configuration", CreatedAt: time.Now().UTC()}
			if err = WriteCatalog(ctx, tx, image.ID, "image", record, 0); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) CreateImage(ctx context.Context, capacity compute.Capacity, dataDir string, req compute.ImageRequest, upload, hash string, expectedBytes int64) (result compute.ImageResult, err error) {
	err = s.Transaction(ctx, func(tx *sql.Tx) error {
		op, exists, err := Replay(ctx, tx, req.RequestID, hash)
		if err != nil {
			return err
		}
		if exists {
			record, err := Catalog[compute.ImageRecord](ctx, tx, op.ResourceID, "image")
			result = compute.ImageResult{Image: record.Info(), Operation: op.Operation}
			return err
		}
		if req.Guest != nil {
			if err := req.Guest.Validate(); err != nil {
				return compute.Problem("invalid_request", "%s", err.Error())
			}
		}
		reserve := int64(9)
		if req.GuestVersion != "" {
			var alreadyInstalled bool
			err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM catalog
				WHERE kind='image' AND json_extract(data,'$.status')!='deleted'
				AND json_extract(data,'$.image.provider')='lima'
				AND json_extract(data,'$.image.arch')=?
				AND (json_extract(data,'$.image.guestVersion')=? OR json_extract(data,'$.image.rootfsSHA256')=?))`,
				req.Arch, req.GuestVersion, req.SHA256).Scan(&alreadyInstalled)
			if err != nil {
				return err
			}
			if alreadyInstalled {
				return compute.Problem("image_conflict", "Guest %s is already registered on this host.", req.GuestVersion)
			}
			reserve = (expectedBytes+(1<<30)-1)>>30 + 1
		}
		if upload != "" {
			info, err := os.Stat(upload)
			if err != nil {
				return err
			}
			reserve = (info.Size()+(1<<30)-1)>>30 + 1
		}
		if err = admit(ctx, tx, capacity, compute.Resources{DiskGiB: reserve}, false); err != nil {
			return err
		}
		id := compute.NewID("image")
		source := "Uploaded file"
		if upload == "" {
			parsed, _ := url.Parse(req.URL)
			source = "HTTPS · " + parsed.Hostname()
		}
		record := compute.ImageRecord{Image: compute.Image{ID: id, Name: req.Name, Provider: "lima", Arch: req.Arch, Rootfs: filepath.Join(dataDir, "images", id, "rootfs"), RootfsSHA256: req.SHA256, Guest: req.Guest, GuestVersion: req.GuestVersion}, Status: "queued", Managed: true, Revision: 1, ReservedGiB: reserve, Source: source, CreatedAt: time.Now().UTC(), UploadPath: upload}
		op = NewOperation(req.RequestID, "", "import-image")
		op.ResourceKind, op.ResourceID, op.Payload = "image", id, json.RawMessage(Encode(ImageChange{URL: req.URL, Upload: upload, Bytes: expectedBytes}))
		if err = InsertOperation(ctx, tx, op, hash, id, ""); err != nil {
			return err
		}
		if err = WriteCatalog(ctx, tx, id, "image", record, reserve); err != nil {
			return err
		}
		result = compute.ImageResult{Image: record.Info(), Operation: op.Operation}
		return nil
	})
	return
}

func (s *Store) DeleteImage(ctx context.Context, id, requestID string, revision int64) (op OperationRecord, err error) {
	if err = compute.ValidateRequestID(requestID); err != nil {
		return
	}
	hash := Fingerprint([]any{"delete-image", id, revision})
	err = s.Transaction(ctx, func(tx *sql.Tx) error {
		var exists bool
		op, exists, err = Replay(ctx, tx, requestID, hash)
		if err != nil || exists {
			return err
		}
		record, err := Catalog[compute.ImageRecord](ctx, tx, id, "image")
		if err != nil {
			return err
		}
		if record.Revision != revision {
			return compute.Problem("revision_conflict", "The image changed. Refresh before removing it.")
		}
		if record.Status == "deleted" {
			return compute.Problem("not_found", "The image was removed.")
		}
		var used int
		if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM machines WHERE status!='deleted' AND json_extract(data,'$.spec.imageId')=?", id).Scan(&used); err != nil {
			return err
		}
		var artifacts int
		if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM catalog WHERE kind!='image' AND json_extract(data,'$.status')!='deleted' AND json_extract(data,'$.spec.imageId')=?", id).Scan(&artifacts); err != nil {
			return err
		}
		if used+artifacts != 0 {
			return compute.Problem("image_conflict", "This image is referenced by a VM, backup or template.")
		}
		op = NewOperation(requestID, "", "delete-image")
		op.ResourceID, op.ResourceKind = id, "image"
		if err = InsertOperation(ctx, tx, op, hash, id); err != nil {
			return err
		}
		record.Status, record.Revision = "deleting", record.Revision+1
		return WriteCatalog(ctx, tx, id, "image", record, record.ReservedGiB)
	})
	return
}

func (s *Store) finishImage(ctx context.Context, tx *sql.Tx, op OperationRecord, observed compute.Observation, operationErr error) error {
	record, err := Catalog[compute.ImageRecord](ctx, tx, op.ResourceID, "image")
	if err != nil {
		return err
	}
	if operationErr != nil {
		record.Status, record.Reason = "failed", operationErr.Error()
	} else if op.Action == "delete-image" {
		record.Status, record.ReservedGiB, record.UploadPath = "deleted", 0, ""
	} else if observed.Image != nil {
		record = *observed.Image
		record.Status, record.Reason = "ready", ""
	} else {
		return compute.Problem("invalid_request", "The image operation did not return its verified state.")
	}
	record.Revision++
	return WriteCatalog(ctx, tx, record.Image.ID, "image", record, record.ReservedGiB)
}
