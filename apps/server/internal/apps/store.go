package apps

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/apps/storeidentity"
	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

//go:embed sdk/sdk.js
var embeddedSDK []byte

const databaseApplicationID = 0x41584131 // AXA1

type Store struct {
	db      *sql.DB
	id      string
	dataDir string
	ownsDB  bool
	now     func() time.Time
}

// OpenShared attaches the apps store to the shared desktop axv.sqlite handle
// and manages disk-backed bundles/blobs under dataDir.
func OpenShared(db *sql.DB, dataDir string) (*Store, error) {
	if db == nil {
		return nil, fmt.Errorf("open apps store: shared SQLite handle is required")
	}
	if dataDir == "" {
		return nil, fmt.Errorf("open apps store: data directory is required")
	}
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, fmt.Errorf("open apps store: %w", err)
	}
	s := &Store{db: db, dataDir: dataDir, ownsDB: false, now: time.Now}
	if err := s.validate(context.Background(), true); err != nil {
		return nil, fmt.Errorf("open apps store: %w", err)
	}
	return s, nil
}

// Open opens a standalone AXA1 apps database (primarily for focused unit tests).
func Open(filename, dataDir string) (*Store, error) {
	if dataDir == "" {
		return nil, fmt.Errorf("open apps store: data directory is required")
	}
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, fmt.Errorf("open apps store: %w", err)
	}
	created := false
	file, createErr := os.OpenFile(filename, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if createErr == nil {
		created = true
		if err := file.Close(); err != nil {
			return nil, err
		}
	} else if !errors.Is(createErr, os.ErrExist) {
		return nil, createErr
	}
	ctx := context.Background()
	db, err := sqlitemigrate.OpenSingleWriter(ctx, filename, sqlitemigrate.OpenOptions{ForeignKeys: true})
	if err != nil {
		return nil, err
	}
	s := &Store{db: db, dataDir: dataDir, ownsDB: true, now: time.Now}
	err = func() error {
		if !created {
			var marker, version int
			if err := db.QueryRow("PRAGMA application_id").Scan(&marker); err != nil {
				return err
			}
			if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
				return err
			}
			if marker != databaseApplicationID || version < 1 {
				return fmt.Errorf("incompatible or uninitialized apps database; no automatic reset is provided")
			}
		}
		if err := sqlitemigrate.Apply(ctx, db, migrationFiles, databaseApplicationID, storeidentity.Seed); err != nil {
			return err
		}
		if err := s.validate(ctx, false); err != nil {
			return err
		}
		return sqlitemigrate.EnableWAL(ctx, db)
	}()
	if err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("open apps store: %w", err)
	}
	return s, nil
}

func (s *Store) Close() error {
	if !s.ownsDB {
		return nil
	}
	return s.db.Close()
}

func (s *Store) ID() string         { return s.id }
func (s *Store) bundlesDir() string { return filepath.Join(s.dataDir, "bundles") }
func (s *Store) blobsDir() string   { return filepath.Join(s.dataDir, "blobs") }
func (s *Store) timestamp() string  { return s.now().UTC().Format(time.RFC3339Nano) }

func (s *Store) validateSchema(ctx context.Context, shared bool) error {
	baseline, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return err
	}
	defer baseline.Close()
	baseline.SetMaxOpenConns(1)
	if err = sqlitemigrate.Apply(ctx, baseline, migrationFiles, databaseApplicationID, nil); err != nil {
		return err
	}
	expected, err := schemaFingerprint(ctx, baseline, shared)
	if err != nil {
		return err
	}
	actual, err := schemaFingerprint(ctx, s.db, shared)
	if err != nil {
		return err
	}
	if actual != expected {
		return fmt.Errorf("unknown apps database layout")
	}
	return nil
}

func schemaFingerprint(ctx context.Context, db *sql.DB, onlyApps bool) ([32]byte, error) {
	query := "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"
	if onlyApps {
		query = "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE tbl_name LIKE 'app_%' ORDER BY type,name"
	}
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return [32]byte{}, err
	}
	defer rows.Close()
	hash := sha256.New()
	encoder := json.NewEncoder(hash)
	for rows.Next() {
		var kind, name, table string
		var ddl sql.NullString
		if err = rows.Scan(&kind, &name, &table, &ddl); err != nil {
			return [32]byte{}, err
		}
		if err = encoder.Encode([]any{kind, name, table, ddl}); err != nil {
			return [32]byte{}, err
		}
	}
	if err = rows.Err(); err != nil {
		return [32]byte{}, err
	}
	var digest [32]byte
	copy(digest[:], hash.Sum(nil))
	return digest, nil
}

func (s *Store) validate(ctx context.Context, shared bool) error {
	var check string
	if err := s.db.QueryRowContext(ctx, "PRAGMA quick_check").Scan(&check); err != nil || check != "ok" {
		return fmt.Errorf("invalid apps database integrity: %s: %w", check, err)
	}
	id, err := storeidentity.Read(ctx, s.db)
	if err != nil {
		return err
	}
	s.id = id
	if err := s.validateSchema(ctx, shared); err != nil {
		return err
	}
	rows, err := s.db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return err
	}
	invalid := rows.Next()
	err = rows.Err()
	_ = rows.Close()
	if invalid || err != nil {
		return fmt.Errorf("invalid apps database references")
	}
	_, err = s.List(ctx)
	return err
}

const recordSelect = `SELECT r.id, r.kind, r.digest, r.manifest_json, r.grants_json, r.service_json, r.generation, r.enabled, r.installed, r.updated_at,
(SELECT COALESCE(SUM(size_bytes), 0) FROM app_kv WHERE app_id = r.id) +
(SELECT COALESCE(SUM(size_bytes), 0) FROM app_blobs WHERE app_id = r.id)
FROM app_records r`

type scanner interface{ Scan(...any) error }

func (s *Store) scanRecord(row scanner) (Record, Manifest, error) {
	var r Record
	var manifestRaw, grantsRaw, serviceRaw []byte
	if err := row.Scan(
		&r.ID, &r.Kind, &r.Digest, &manifestRaw, &grantsRaw, &serviceRaw,
		&r.Generation, &r.Enabled, &r.Installed, &r.UpdatedAt, &r.DataBytes,
	); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return r, Manifest{}, failure("app_not_found", "The application was not found.")
		}
		return r, Manifest{}, err
	}
	var manifest Manifest
	if err := decodeJSON(manifestRaw, &manifest); err != nil {
		return r, Manifest{}, fmt.Errorf("invalid stored manifest for %s: %w", r.ID, err)
	}
	manifest, err := normalizeManifest(manifest)
	if err != nil {
		return r, Manifest{}, err
	}
	var grants Capabilities
	if err := decodeJSON(grantsRaw, &grants); err != nil {
		return r, Manifest{}, fmt.Errorf("invalid stored grants for %s: %w", r.ID, err)
	}
	grants, err = validateGrantsSubset(manifest.Capabilities, grants)
	if err != nil {
		return r, Manifest{}, err
	}
	if r.ID != manifest.ID || r.Generation < 1 || (!r.Installed && r.Enabled) {
		return r, Manifest{}, fmt.Errorf("invalid application record %s", r.ID)
	}
	r.Title = manifest.Title
	r.Description = manifest.Description
	r.Version = manifest.Version
	r.APIVersion = manifest.APIVersion
	r.Entry = manifest.Entry
	r.Icon = manifest.Icon
	r.HasIconFile = manifest.IconFile != ""
	if r.HasIconFile && r.Installed && r.Kind == KindBundle && r.Digest != "" {
		r.IconURL = fmt.Sprintf("/api/apps/%s/icon/%s/%s", r.ID, s.id, r.Digest)
	}
	r.Window = manifest.Window
	r.Capabilities = manifest.Capabilities
	r.Grants = grants
	if r.Kind == KindService {
		var svc ServiceConfig
		if err := decodeJSON(serviceRaw, &svc); err != nil {
			return r, Manifest{}, fmt.Errorf("invalid stored service config for %s: %w", r.ID, err)
		}
		svc, err = normalizeServiceConfig(svc)
		if err != nil {
			return r, Manifest{}, err
		}
		r.Service = &svc
	}
	return r, manifest, nil
}

func (s *Store) List(ctx context.Context) ([]Record, error) {
	rows, err := s.db.QueryContext(ctx, recordSelect+" ORDER BY r.id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Record{}
	for rows.Next() {
		r, _, err := s.scanRecord(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, r)
	}
	return list, rows.Err()
}

func (s *Store) Get(ctx context.Context, id string) (Record, error) {
	r, _, err := s.scanRecord(s.db.QueryRowContext(ctx, recordSelect+" WHERE r.id=?", id))
	return r, err
}

func (s *Store) readTxRecord(ctx context.Context, tx *sql.Tx, id string) (Record, Manifest, error) {
	return s.scanRecord(tx.QueryRowContext(ctx, recordSelect+" WHERE r.id=?", id))
}

func isCode(err error, code string) bool { var e *Error; return errors.As(err, &e) && e.Code == code }

func conflict() error {
	return failure("app_conflict", "The application changed. Refresh its status and review the action again.")
}

func (s *Store) InstallBundle(ctx context.Context, bundle *ParsedBundle, requestedGrants *Capabilities, expected *int64) (app Record, created bool, err error) {
	if bundle == nil {
		return app, false, failure("invalid_app_bundle", "Provide an application bundle.")
	}
	grants := bundle.Manifest.Capabilities
	if requestedGrants != nil {
		grants, err = validateGrantsSubset(bundle.Manifest.Capabilities, *requestedGrants)
		if err != nil {
			return app, false, err
		}
	}
	manifestBytes, err := json.Marshal(bundle.Manifest)
	if err != nil {
		return app, false, err
	}
	grantsBytes, err := json.Marshal(grants)
	if err != nil {
		return app, false, err
	}
	if err := writeBundleDir(s.bundlesDir(), bundle.Digest, bundle.Files); err != nil {
		return app, false, err
	}
	now := s.timestamp()
	err = sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		current, _, err := s.readTxRecord(ctx, tx, bundle.Manifest.ID)
		if err != nil && !isCode(err, "app_not_found") {
			return err
		}
		created = isCode(err, "app_not_found")
		if created && expected != nil || !created && (expected == nil || *expected != current.Generation) {
			return conflict()
		}
		generation := int64(1)
		enabled := true
		if !created {
			if current.Kind != KindBundle {
				return failure("app_conflict", "An application with this ID already exists with a different type.")
			}
			if current.Generation == math.MaxInt64 {
				return conflict()
			}
			generation = current.Generation + 1
			if current.Installed {
				enabled = current.Enabled
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO app_records(id,kind,digest,manifest_json,grants_json,service_json,generation,enabled,installed,created_at,updated_at)
VALUES(?,?,?,?,?,'null',?,?,1,?,?)
ON CONFLICT(id) DO UPDATE SET
	digest=excluded.digest,
	manifest_json=excluded.manifest_json,
	grants_json=excluded.grants_json,
	generation=excluded.generation,
	enabled=excluded.enabled,
	installed=1,
	updated_at=excluded.updated_at`,
			bundle.Manifest.ID, KindBundle, bundle.Digest, string(manifestBytes), string(grantsBytes), generation, enabled, now, now); err != nil {
			return err
		}
		app, _, err = s.readTxRecord(ctx, tx, bundle.Manifest.ID)
		return err
	})
	if err == nil {
		_ = s.GC(ctx)
	}
	return app, created, err
}

func (s *Store) UpdateApp(ctx context.Context, id string, expected int64, enabled *bool, grants *Capabilities) (app Record, err error) {
	now := s.timestamp()
	err = sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		current, manifest, err := s.readTxRecord(ctx, tx, id)
		if err != nil {
			return err
		}
		if current.Generation != expected || current.Generation == math.MaxInt64 || !current.Installed {
			return conflict()
		}
		nextEnabled := current.Enabled
		if enabled != nil {
			nextEnabled = *enabled
		}
		nextGrants := current.Grants
		if grants != nil {
			nextGrants, err = validateGrantsSubset(manifest.Capabilities, *grants)
			if err != nil {
				return err
			}
		}
		grantsBytes, err := json.Marshal(nextGrants)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE app_records SET enabled=?, grants_json=?, generation=generation+1, updated_at=? WHERE id=?",
			nextEnabled, string(grantsBytes), now, id); err != nil {
			return err
		}
		app, _, err = s.readTxRecord(ctx, tx, id)
		return err
	})
	return app, err
}

func (s *Store) Uninstall(ctx context.Context, id string, expected int64) (app Record, err error) {
	now := s.timestamp()
	err = sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		current, _, err := s.readTxRecord(ctx, tx, id)
		if err != nil {
			return err
		}
		if current.Generation != expected || current.Generation == math.MaxInt64 || !current.Installed {
			return conflict()
		}
		if _, err = tx.ExecContext(ctx, "UPDATE app_records SET enabled=0, installed=0, generation=generation+1, updated_at=? WHERE id=?",
			now, id); err != nil {
			return err
		}
		app, _, err = s.readTxRecord(ctx, tx, id)
		return err
	})
	if err == nil {
		_ = s.GC(ctx)
	}
	return app, err
}

func (s *Store) ReadIcon(ctx context.Context, id, digest string) ([]byte, string, error) {
	var relPath string
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		app, manifest, err := s.readTxRecord(ctx, tx, id)
		if err != nil {
			return err
		}
		if !app.Installed || app.Kind != KindBundle || app.Digest != digest || manifest.IconFile == "" {
			return failure("app_not_found", "Application icon is unavailable.")
		}
		relPath = manifest.IconFile
		return nil
	})
	if err != nil {
		return nil, "", err
	}
	return readBundleFile(s.bundlesDir(), digest, relPath)
}

func (s *Store) ReadBundleAsset(ctx context.Context, id, digest string, generation int64, relPath string) ([]byte, string, error) {
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		app, _, err := s.readTxRecord(ctx, tx, id)
		if err != nil {
			return err
		}
		if !app.Installed || !app.Enabled || app.Kind != KindBundle || app.Digest != digest || app.Generation != generation {
			return expired()
		}
		return nil
	})
	if err != nil {
		return nil, "", err
	}
	return readBundleFile(s.bundlesDir(), digest, relPath)
}

func (s *Store) scope(ctx context.Context, id, digest string, generation int64) (Record, error) {
	var app Record
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		current, _, err := s.readTxRecord(ctx, tx, id)
		if err != nil && !isCode(err, "app_not_found") {
			return err
		}
		if err != nil || !current.Installed || !current.Enabled || current.Digest != digest || current.Generation != generation {
			return expired()
		}
		app = current
		return nil
	})
	return app, err
}

// GC removes unreferenced bundle directories and unreferenced blob files from disk.
func (s *Store) GC(ctx context.Context) error {
	activeDigests := map[string]bool{}
	rows, err := s.db.QueryContext(ctx, "SELECT DISTINCT digest FROM app_records WHERE kind='bundle' AND installed=1 AND digest <> ''")
	if err != nil {
		return err
	}
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err == nil && d != "" {
			activeDigests[d] = true
		}
	}
	_ = rows.Close()
	if entries, err := os.ReadDir(s.bundlesDir()); err == nil {
		for _, entry := range entries {
			name := entry.Name()
			if len(name) == 64 && !activeDigests[name] {
				_ = os.RemoveAll(filepath.Join(s.bundlesDir(), name))
			}
		}
	}

	activeBlobs := map[string]bool{}
	blobRows, err := s.db.QueryContext(ctx, "SELECT DISTINCT sha256 FROM app_blobs")
	if err != nil {
		return err
	}
	for blobRows.Next() {
		var sum string
		if err := blobRows.Scan(&sum); err == nil && sum != "" {
			activeBlobs[sum] = true
		}
	}
	_ = blobRows.Close()
	if entries, err := os.ReadDir(s.blobsDir()); err == nil {
		for _, entry := range entries {
			name := entry.Name()
			if len(name) == 64 && !activeBlobs[name] {
				_ = os.Remove(filepath.Join(s.blobsDir(), name))
			}
		}
	}
	return nil
}
