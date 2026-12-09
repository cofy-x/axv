// Package storage owns persisted desktop state, host project registrations, and Codex routing.
package storage

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"

	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

type Store struct{ db *sql.DB }

func Open(filename string) (*Store, error) {
	ctx := context.Background()
	db, err := sqlitemigrate.OpenSingleWriter(ctx, filename, sqlitemigrate.OpenOptions{ForeignKeys: true})
	if err != nil {
		return nil, err
	}
	s := &Store{db: db}
	if err = s.migrate(ctx); err != nil {
		db.Close()
		return nil, err
	}
	// WAL mode persists in the database header. Change it only after accepting
	// this database so a rejected format is left intact for recovery.
	if err = sqlitemigrate.EnableWAL(ctx, db); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

// DB exposes the underlying single-writer SQLite handle for colocated desktop adapters.
func (s *Store) DB() *sql.DB { return s.db }

func (s *Store) Ping(ctx context.Context) error { return s.db.PingContext(ctx) }

func (s *Store) transaction(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func id() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

func randomUUID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:]), nil
}

// Error describes a rejected storage operation without choosing an HTTP status.
type Error struct {
	Code, Message string
}

func (e *Error) Error() string { return e.Message }

func problem(code, message string) error { return &Error{Code: code, Message: message} }

type Preferences struct {
	Wallpaper   string `json:"wallpaper"`
	IconSnap    bool   `json:"iconSnap"`
	Clock24Hour bool   `json:"clock24Hour"`
}

type Bootstrap struct {
	DatabaseID  string          `json:"databaseId"`
	Preferences Preferences     `json:"preferences"`
	Layout      json.RawMessage `json:"layout"`
	LayoutError string          `json:"layoutError,omitempty"`
}
