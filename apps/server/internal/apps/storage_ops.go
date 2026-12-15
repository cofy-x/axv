package apps

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

type KVItem struct {
	Key       string          `json:"key"`
	Value     json.RawMessage `json:"value,omitempty"`
	Revision  int64           `json:"revision"`
	SizeBytes int64           `json:"sizeBytes"`
	UpdatedAt string          `json:"updatedAt"`
}

type KVGetResult struct {
	Key       string          `json:"key"`
	Exists    bool            `json:"exists"`
	Value     json.RawMessage `json:"value,omitempty"`
	Revision  int64           `json:"revision"`
	UpdatedAt string          `json:"updatedAt,omitempty"`
}

type KVListResult struct {
	Items []KVItem `json:"items"`
}

type BlobMeta struct {
	Key         string `json:"key"`
	ContentType string `json:"contentType"`
	SizeBytes   int64  `json:"sizeBytes"`
	Revision    int64  `json:"revision"`
	UpdatedAt   string `json:"updatedAt"`
}

type BlobGetResult struct {
	Key         string `json:"key"`
	Exists      bool   `json:"exists"`
	ContentType string `json:"contentType,omitempty"`
	SizeBytes   int64  `json:"sizeBytes,omitempty"`
	Revision    int64  `json:"revision"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
	DataBase64  string `json:"dataBase64,omitempty"`
}

type BlobListResult struct {
	Items []BlobMeta `json:"items"`
}

type ExportBlob struct {
	BlobMeta
	DataBase64 string `json:"dataBase64"`
}

type ExportPayload struct {
	AppID      string       `json:"appId"`
	ExportedAt string       `json:"exportedAt"`
	KV         []KVItem     `json:"kv"`
	Blobs      []ExportBlob `json:"blobs"`
}

func validStorageKey(key string) bool {
	return len(key) >= 1 && len(key) <= 256 && strings.IndexFunc(key, unicode.IsControl) < 0
}

func (s *Store) checkStorageGrantTx(ctx context.Context, tx *sql.Tx, sess session) error {
	if sess.storeID != s.id {
		return storeChanged()
	}
	app, _, err := s.readTxRecord(ctx, tx, sess.app)
	if err != nil {
		return expired()
	}
	if !app.Installed || !app.Enabled || app.Digest != sess.digest || app.Generation != sess.generation {
		return expired()
	}
	if !app.Grants.Storage {
		return failure("app_capability_denied", "This application does not have storage permission.")
	}
	return nil
}

func appUsageBytesTx(ctx context.Context, tx *sql.Tx, appID string) (int64, error) {
	var total int64
	err := tx.QueryRowContext(ctx, `SELECT
		(SELECT COALESCE(SUM(size_bytes), 0) FROM app_kv WHERE app_id = ?) +
		(SELECT COALESCE(SUM(size_bytes), 0) FROM app_blobs WHERE app_id = ?)`, appID, appID).Scan(&total)
	return total, err
}

func (s *Store) KVGet(ctx context.Context, sess session, key string) (KVGetResult, error) {
	if !validStorageKey(key) {
		return KVGetResult{}, failure("invalid_storage_key", "Provide a storage key of 1 to 256 printable characters.")
	}
	var out KVGetResult
	out.Key = key
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := s.checkStorageGrantTx(ctx, tx, sess); err != nil {
			return err
		}
		var raw string
		err := tx.QueryRowContext(ctx, "SELECT value, revision, updated_at FROM app_kv WHERE app_id=? AND key=?", sess.app, key).
			Scan(&raw, &out.Revision, &out.UpdatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			out.Exists = false
			return nil
		}
		if err != nil {
			return err
		}
		out.Exists = true
		out.Value = json.RawMessage(raw)
		return nil
	})
	return out, err
}

func (s *Store) KVSet(ctx context.Context, sess session, key string, value json.RawMessage, expected *int64) (KVItem, error) {
	if !validStorageKey(key) {
		return KVItem{}, failure("invalid_storage_key", "Provide a storage key of 1 to 256 printable characters.")
	}
	if len(value) == 0 || len(value) > MaxKVValueBytes || !json.Valid(value) {
		return KVItem{}, failure("invalid_storage_value", "Provide valid JSON data of at most 1 MiB.")
	}
	var out KVItem
	now := s.timestamp()
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := s.checkStorageGrantTx(ctx, tx, sess); err != nil {
			return err
		}
		var currentRev, currentSize int64
		err := tx.QueryRowContext(ctx, "SELECT revision, size_bytes FROM app_kv WHERE app_id=? AND key=?", sess.app, key).Scan(&currentRev, &currentSize)
		exists := true
		if errors.Is(err, sql.ErrNoRows) {
			exists = false
			currentRev = 0
			currentSize = 0
		} else if err != nil {
			return err
		}
		if expected != nil && *expected != currentRev {
			return failure("revision_conflict", "The stored key changed before this write completed.")
		}
		usage, err := appUsageBytesTx(ctx, tx, sess.app)
		if err != nil {
			return err
		}
		newSize := int64(len(value))
		if usage-currentSize+newSize > MaxAppDataBytes {
			return failure("storage_quota_exceeded", "Application storage quota (32 MiB) exceeded.")
		}
		nextRev := currentRev + 1
		if !exists {
			if _, err := tx.ExecContext(ctx, "INSERT INTO app_kv(app_id,key,value,size_bytes,revision,updated_at) VALUES(?,?,?,?,?,?)",
				sess.app, key, string(value), newSize, nextRev, now); err != nil {
				return err
			}
		} else {
			if _, err := tx.ExecContext(ctx, "UPDATE app_kv SET value=?, size_bytes=?, revision=?, updated_at=? WHERE app_id=? AND key=?",
				string(value), newSize, nextRev, now, sess.app, key); err != nil {
				return err
			}
		}
		out = KVItem{Key: key, Value: value, Revision: nextRev, SizeBytes: newSize, UpdatedAt: now}
		return nil
	})
	return out, err
}

func (s *Store) KVDelete(ctx context.Context, sess session, key string, expected *int64) (bool, error) {
	if !validStorageKey(key) {
		return false, failure("invalid_storage_key", "Provide a storage key of 1 to 256 printable characters.")
	}
	deleted := false
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := s.checkStorageGrantTx(ctx, tx, sess); err != nil {
			return err
		}
		var currentRev int64
		err := tx.QueryRowContext(ctx, "SELECT revision FROM app_kv WHERE app_id=? AND key=?", sess.app, key).Scan(&currentRev)
		if errors.Is(err, sql.ErrNoRows) {
			if expected != nil && *expected != 0 {
				return failure("revision_conflict", "The stored key no longer exists.")
			}
			return nil
		}
		if err != nil {
			return err
		}
		if expected != nil && *expected != currentRev {
			return failure("revision_conflict", "The stored key changed before this delete completed.")
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM app_kv WHERE app_id=? AND key=?", sess.app, key); err != nil {
			return err
		}
		deleted = true
		return nil
	})
	return deleted, err
}

func (s *Store) KVList(ctx context.Context, sess session, prefix string, limit int, includeValues bool) (KVListResult, error) {
	if len(prefix) > 256 || strings.IndexFunc(prefix, unicode.IsControl) >= 0 {
		return KVListResult{}, failure("invalid_storage_key", "Provide a valid key prefix.")
	}
	if limit <= 0 || limit > MaxKVListLimit {
		limit = MaxKVListLimit
	}
	items := []KVItem{}
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := s.checkStorageGrantTx(ctx, tx, sess); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx,
			"SELECT key, value, revision, size_bytes, updated_at FROM app_kv WHERE app_id=? AND substr(key, 1, length(?)) = ? ORDER BY key LIMIT ?",
			sess.app, prefix, prefix, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item KVItem
			var raw string
			if err := rows.Scan(&item.Key, &raw, &item.Revision, &item.SizeBytes, &item.UpdatedAt); err != nil {
				return err
			}
			if includeValues {
				item.Value = json.RawMessage(raw)
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	return KVListResult{Items: items}, err
}

func (s *Store) writeBlobFile(data []byte) (string, error) {
	if err := os.MkdirAll(s.blobsDir(), 0700); err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	target := filepath.Join(s.blobsDir(), digest)
	if _, err := os.Stat(target); err == nil {
		return digest, nil
	}
	tmp, err := os.CreateTemp(s.blobsDir(), ".tmp-"+digest[:12]+"-")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		_ = os.Remove(tmpPath)
		if _, statErr := os.Stat(target); statErr == nil {
			return digest, nil
		}
		return "", err
	}
	return digest, nil
}

func (s *Store) BlobPut(ctx context.Context, sess session, key, contentType string, data []byte, expected *int64) (BlobMeta, error) {
	if !validStorageKey(key) {
		return BlobMeta{}, failure("invalid_storage_key", "Provide a blob key of 1 to 256 printable characters.")
	}
	if len(data) > MaxBlobBytes {
		return BlobMeta{}, failure("invalid_storage_value", "Blob exceeds the 4 MiB per-item limit.")
	}
	contentType = strings.TrimSpace(contentType)
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	if len(contentType) > 128 || strings.IndexFunc(contentType, unicode.IsControl) >= 0 {
		return BlobMeta{}, failure("invalid_storage_value", "Provide a valid blob content type.")
	}
	digest, err := s.writeBlobFile(data)
	if err != nil {
		return BlobMeta{}, err
	}
	var out BlobMeta
	now := s.timestamp()
	err = sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := s.checkStorageGrantTx(ctx, tx, sess); err != nil {
			return err
		}
		var currentRev, currentSize int64
		err := tx.QueryRowContext(ctx, "SELECT revision, size_bytes FROM app_blobs WHERE app_id=? AND key=?", sess.app, key).Scan(&currentRev, &currentSize)
		exists := true
		if errors.Is(err, sql.ErrNoRows) {
			exists = false
		} else if err != nil {
			return err
		}
		if expected != nil && *expected != currentRev {
			return failure("revision_conflict", "The stored blob changed before this write completed.")
		}
		usage, err := appUsageBytesTx(ctx, tx, sess.app)
		if err != nil {
			return err
		}
		newSize := int64(len(data))
		if usage-currentSize+newSize > MaxAppDataBytes {
			return failure("storage_quota_exceeded", "Application storage quota (32 MiB) exceeded.")
		}
		nextRev := currentRev + 1
		if !exists {
			if _, err := tx.ExecContext(ctx, "INSERT INTO app_blobs(app_id,key,sha256,content_type,size_bytes,revision,updated_at) VALUES(?,?,?,?,?,?,?)",
				sess.app, key, digest, contentType, newSize, nextRev, now); err != nil {
				return err
			}
		} else {
			if _, err := tx.ExecContext(ctx, "UPDATE app_blobs SET sha256=?, content_type=?, size_bytes=?, revision=?, updated_at=? WHERE app_id=? AND key=?",
				digest, contentType, newSize, nextRev, now, sess.app, key); err != nil {
				return err
			}
		}
		out = BlobMeta{Key: key, ContentType: contentType, SizeBytes: newSize, Revision: nextRev, UpdatedAt: now}
		return nil
	})
	return out, err
}

func (s *Store) BlobGet(ctx context.Context, sess session, key string) (BlobGetResult, error) {
	if !validStorageKey(key) {
		return BlobGetResult{}, failure("invalid_storage_key", "Provide a blob key of 1 to 256 printable characters.")
	}
	var out BlobGetResult
	out.Key = key
	var digest string
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := s.checkStorageGrantTx(ctx, tx, sess); err != nil {
			return err
		}
		err := tx.QueryRowContext(ctx, "SELECT sha256, content_type, size_bytes, revision, updated_at FROM app_blobs WHERE app_id=? AND key=?", sess.app, key).
			Scan(&digest, &out.ContentType, &out.SizeBytes, &out.Revision, &out.UpdatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			out.Exists = false
			return nil
		}
		if err != nil {
			return err
		}
		out.Exists = true
		return nil
	})
	if err != nil || !out.Exists {
		return out, err
	}
	raw, err := os.ReadFile(filepath.Join(s.blobsDir(), digest))
	if err != nil {
		return BlobGetResult{}, err
	}
	out.DataBase64 = base64.StdEncoding.EncodeToString(raw)
	return out, nil
}

func (s *Store) BlobDelete(ctx context.Context, sess session, key string, expected *int64) (bool, error) {
	if !validStorageKey(key) {
		return false, failure("invalid_storage_key", "Provide a blob key of 1 to 256 printable characters.")
	}
	deleted := false
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := s.checkStorageGrantTx(ctx, tx, sess); err != nil {
			return err
		}
		var currentRev int64
		err := tx.QueryRowContext(ctx, "SELECT revision FROM app_blobs WHERE app_id=? AND key=?", sess.app, key).Scan(&currentRev)
		if errors.Is(err, sql.ErrNoRows) {
			if expected != nil && *expected != 0 {
				return failure("revision_conflict", "The stored blob no longer exists.")
			}
			return nil
		}
		if err != nil {
			return err
		}
		if expected != nil && *expected != currentRev {
			return failure("revision_conflict", "The stored blob changed before this delete completed.")
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM app_blobs WHERE app_id=? AND key=?", sess.app, key); err != nil {
			return err
		}
		deleted = true
		return nil
	})
	if err == nil && deleted {
		_ = s.GC(ctx)
	}
	return deleted, err
}

func (s *Store) BlobList(ctx context.Context, sess session, prefix string, limit int) (BlobListResult, error) {
	if len(prefix) > 256 || strings.IndexFunc(prefix, unicode.IsControl) >= 0 {
		return BlobListResult{}, failure("invalid_storage_key", "Provide a valid key prefix.")
	}
	if limit <= 0 || limit > MaxKVListLimit {
		limit = MaxKVListLimit
	}
	items := []BlobMeta{}
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := s.checkStorageGrantTx(ctx, tx, sess); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx,
			"SELECT key, content_type, size_bytes, revision, updated_at FROM app_blobs WHERE app_id=? AND substr(key, 1, length(?)) = ? ORDER BY key LIMIT ?",
			sess.app, prefix, prefix, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item BlobMeta
			if err := rows.Scan(&item.Key, &item.ContentType, &item.SizeBytes, &item.Revision, &item.UpdatedAt); err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	return BlobListResult{Items: items}, err
}

func (s *Store) ExportData(ctx context.Context, id string) (ExportPayload, error) {
	payload := ExportPayload{
		AppID:      id,
		ExportedAt: s.timestamp(),
		KV:         []KVItem{},
		Blobs:      []ExportBlob{},
	}
	type blobRow struct {
		meta   BlobMeta
		digest string
	}
	var blobRows []blobRow
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if _, _, err := s.readTxRecord(ctx, tx, id); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT key, value, revision, size_bytes, updated_at FROM app_kv WHERE app_id=? ORDER BY key", id)
		if err != nil {
			return err
		}
		for rows.Next() {
			var item KVItem
			var raw string
			if err := rows.Scan(&item.Key, &raw, &item.Revision, &item.SizeBytes, &item.UpdatedAt); err != nil {
				_ = rows.Close()
				return err
			}
			item.Value = json.RawMessage(raw)
			payload.KV = append(payload.KV, item)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()

		bRows, err := tx.QueryContext(ctx, "SELECT key, sha256, content_type, size_bytes, revision, updated_at FROM app_blobs WHERE app_id=? ORDER BY key", id)
		if err != nil {
			return err
		}
		for bRows.Next() {
			var br blobRow
			if err := bRows.Scan(&br.meta.Key, &br.digest, &br.meta.ContentType, &br.meta.SizeBytes, &br.meta.Revision, &br.meta.UpdatedAt); err != nil {
				_ = bRows.Close()
				return err
			}
			blobRows = append(blobRows, br)
		}
		err = bRows.Err()
		_ = bRows.Close()
		return err
	})
	if err != nil {
		return ExportPayload{}, err
	}
	for _, br := range blobRows {
		raw, err := os.ReadFile(filepath.Join(s.blobsDir(), br.digest))
		if err != nil {
			return ExportPayload{}, err
		}
		payload.Blobs = append(payload.Blobs, ExportBlob{
			BlobMeta:   br.meta,
			DataBase64: base64.StdEncoding.EncodeToString(raw),
		})
	}
	return payload, nil
}

func (s *Store) PurgeData(ctx context.Context, id string, expectedGeneration int64) (Record, error) {
	var app Record
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		current, _, err := s.readTxRecord(ctx, tx, id)
		if err != nil {
			return err
		}
		if current.Generation != expectedGeneration {
			return conflict()
		}
		if current.Installed {
			return failure("app_conflict", "Uninstall the application before clearing its saved data.")
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM app_kv WHERE app_id=?", id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM app_blobs WHERE app_id=?", id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM app_records WHERE id=?", id); err != nil {
			return err
		}
		current.DataBytes = 0
		app = current
		return nil
	})
	if err == nil {
		_ = s.GC(ctx)
	}
	return app, err
}
