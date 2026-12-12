package extensions

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/storage"
)

func TestPublishedDatabasesPreserveTheirExtensionIdentity(t *testing.T) {
	const storedID = "accab234-5678-4abc-9000-123456789012"
	for _, tc := range []struct{ name, catalog string }{
		{"AXE2", "migrations/0001_initial.sql"},
		{"AXV7", "../storage/migrations/0001_initial.sql"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// Recreate a previously seeded database directly from its published
			// catalog so neither initializer under test produces the fixture ID.
			ddl, err := os.ReadFile(tc.catalog)
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), "published.sqlite")
			db, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if _, err := db.ExecContext(t.Context(), string(ddl)); err != nil {
				t.Fatal(err)
			}
			if _, err := db.ExecContext(t.Context(), "PRAGMA user_version=1; INSERT INTO extension_identity(singleton,store_id) VALUES(1,?)", storedID); err != nil {
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			var store *Store
			if tc.name == "AXV7" {
				desktop, err := storage.Open(path)
				if err != nil {
					t.Fatal(err)
				}
				defer desktop.Close()
				store, err = OpenShared(desktop.DB())
				if err != nil {
					t.Fatal(err)
				}
			} else {
				store, err = Open(path)
				if err != nil {
					t.Fatal(err)
				}
			}
			defer store.Close()
			if store.ID() != storedID {
				t.Fatalf("store identity changed to %q", store.ID())
			}
		})
	}
}
