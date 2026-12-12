// Package storeidentity owns the persisted UUID of an installed extension store.
package storeidentity

import (
	"context"
	"crypto/rand"
	"database/sql"
	"fmt"
	"regexp"
)

var uuidV4 = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// Seed establishes the store identity inside the initial migration transaction.
func Seed(ctx context.Context, tx *sql.Tx) error {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	id := fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
	_, err := tx.ExecContext(ctx, "INSERT INTO extension_identity(singleton,store_id) VALUES(1,?)", id)
	return err
}

// Read validates the existing identity without modifying the store.
func Read(ctx context.Context, db *sql.DB) (string, error) {
	var id string
	if err := db.QueryRowContext(ctx, "SELECT store_id FROM extension_identity WHERE singleton=1").Scan(&id); err != nil {
		return "", err
	}
	if !uuidV4.MatchString(id) {
		return "", fmt.Errorf("invalid extension store identity")
	}
	return id, nil
}
