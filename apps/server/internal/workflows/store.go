package workflows

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
	"github.com/cofy-x/axv/apps/server/internal/platform/owneddir"
	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Problem string

func (p Problem) Error() string { return string(p) }

const (
	stale    = Problem("This record changed. Refresh before acting on it.")
	damaged  = Problem("Workflow records failed integrity checks. Preserve the store for recovery.")
	occupied = Problem("Another run owns this project. Inspect or finish that run first.")
)

func stamp() string { return time.Now().UTC().Format(time.RFC3339Nano) }

func Open(parent context.Context, dir string, projects *storage.Store, executor Executor) (*Service, error) {
	if err := owneddir.Ensure(dir, "axv-workflows"); err != nil {
		return nil, err
	}
	lock, err := filelock.TryLock(filepath.Join(dir, "scheduler.lock"))
	if err != nil {
		return nil, err
	}
	success := false
	defer func() {
		if !success {
			lock.Close()
		}
	}()
	name := filepath.Join(dir, "workflows.sqlite")
	f, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err == nil {
		err = f.Close()
	} else if os.IsExist(err) {
		var info os.FileInfo
		info, err = os.Lstat(name)
		if err == nil && (!info.Mode().IsRegular() || info.Size() == 0) {
			return nil, damaged
		}
	}
	if err != nil {
		return nil, err
	}
	db, err := sqlitemigrate.OpenSingleWriter(parent, name, sqlitemigrate.OpenOptions{ForeignKeys: true})
	if err != nil {
		return nil, err
	}
	defer func() {
		if !success {
			db.Close()
		}
	}()
	desktop, err := projects.DatabaseID(parent)
	if err != nil {
		return nil, err
	}
	err = sqlitemigrate.Apply(parent, db, migrations, 0x41585731, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO identity VALUES(1,?,?)", rand.Text(), desktop)
		return err
	})
	if err != nil {
		return nil, err
	}
	var id string
	if db.QueryRow("SELECT id FROM identity WHERE singleton=1 AND desktop=?", desktop).Scan(&id) != nil || id == "" {
		return nil, damaged
	}
	if err = sqlitemigrate.EnableWAL(parent, db); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(parent)
	s := &Service{db: db, lock: lock, dir: dir, projects: projects, executor: executor, id: id, ctx: ctx, cancel: cancel, wake: make(chan struct{}, 1), workers: map[string]context.CancelFunc{}, live: liveAttempts{}, designers: make(chan struct{}, 2)}
	if err = s.reconcile(); err != nil {
		cancel()
		return nil, err
	}
	success = true
	s.wg.Go(s.schedule)
	return s, nil
}

func (s *Service) Close() error {
	s.cancel()
	s.wg.Wait()
	return errors.Join(s.db.Close(), s.lock.Close())
}

type reader interface {
	QueryRow(query string, args ...any) *sql.Row
	Query(query string, args ...any) (*sql.Rows, error)
}

func decode[T any](data string) (T, error) {
	var v T
	if json.Unmarshal([]byte(data), &v, json.RejectUnknownMembers(true)) != nil {
		return v, damaged
	}
	return v, nil
}
func collect[T any](db reader, q string, args ...any) ([]T, error) {
	rows, err := db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []T{}
	for rows.Next() {
		var body string
		if err = rows.Scan(&body); err != nil {
			return nil, err
		}
		v, err := decode[T](body)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func flow(db reader, id string) (Workflow, error) {
	var w Workflow
	var b string
	err := db.QueryRow(`SELECT w.id,w.project,w.enabled,w.archived,w.version,v.body FROM workflows w
 JOIN versions v ON v.workflow=w.id AND v.version=w.version WHERE w.id=?`, id).Scan(&w.ID, &w.ProjectID, &w.Enabled, &w.Archived, &w.Version, &b)
	if err != nil {
		return w, err
	}
	version, err := decode[Version](b)
	if err != nil || version.Version != w.Version || Validate(version.Definition) != nil {
		return w, damaged
	}
	w.Definition = version.Definition
	return w, nil
}
func putVersion(tx *sql.Tx, w *Workflow, reason string) error {
	if !validText(reason, 4096, false) {
		return Problem("Remove credentials and keep the version note within 4 KiB.")
	}
	if err := Validate(w.Definition); err != nil {
		return Problem(err.Error())
	}
	w.Version++
	data, err := json.Marshal(Version{w.Version, w.Definition, reason, stamp()})
	if err != nil {
		return err
	}
	if len(data) > 192<<10 {
		return Problem("Keep the workflow definition within 192 KiB.")
	}
	_, err = tx.Exec(`INSERT INTO workflows VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
 enabled=excluded.enabled,archived=excluded.archived,version=excluded.version`, w.ID, w.ProjectID, w.Enabled, w.Archived, w.Version)
	if err != nil {
		return err
	}
	_, err = tx.Exec("INSERT INTO versions VALUES(?,?,?)", w.ID, w.Version, string(data))
	return err
}

func (s *Service) Save(ctx context.Context, w Workflow, reason string) (Workflow, error) {
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if w.ID == "" {
			if w.Version != 0 {
				return stale
			}
			if _, err := s.project(ctx, w.ProjectID); err != nil {
				return err
			}
			w.ID = rand.Text()
		} else {
			prev, err := flow(tx, w.ID)
			if err != nil {
				return err
			}
			if prev.ProjectID != w.ProjectID || w.Version != prev.Version {
				return stale
			}
		}
		w.Latest = nil
		if w.Archived {
			w.Enabled = false
		}
		return putVersion(tx, &w, reason)
	})
	return w, err
}

func (s *Service) Template(ctx context.Context, id string, version int) (Definition, error) {
	w, err := flow(s.db, id)
	if err != nil {
		return Definition{}, err
	}
	if w.Version != version {
		return Definition{}, stale
	}
	d := Portable(w.Definition)
	b, err := json.Marshal(d)
	if err != nil {
		return d, err
	}
	_, err = s.db.ExecContext(ctx, "INSERT OR IGNORE INTO templates VALUES(?)", string(b))
	return d, err
}

type Catalog struct {
	Workflows    []Workflow   `json:"workflows"`
	Templates    []Definition `json:"templates"`
	Capabilities []string     `json:"capabilities"`
}

func (s *Service) List(ctx context.Context) (Catalog, error) {
	list := Catalog{Workflows: []Workflow{}, Templates: Templates(), Capabilities: capabilities()}
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		templates, err := collect[Definition](tx, "SELECT body FROM templates ORDER BY rowid DESC LIMIT 100")
		if err != nil {
			return err
		}
		list.Templates = append(list.Templates, templates...)
		rows, err := tx.Query("SELECT id,coalesce((SELECT summary FROM runs WHERE workflow=w.id ORDER BY rowid DESC LIMIT 1),'') FROM workflows w ORDER BY rowid DESC")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, b string
			if err = rows.Scan(&id, &b); err != nil {
				return err
			}
			w, err := flow(tx, id)
			if err != nil {
				return err
			}
			if b != "" {
				v, err := decode[Summary](b)
				if err != nil {
					return err
				}
				w.Latest = &v
			}
			list.Workflows = append(list.Workflows, w)
		}
		return rows.Err()
	})
	return list, err
}

type Detail struct {
	Versions []Version `json:"versions"`
	Runs     []Summary `json:"runs"`
}

func (s *Service) Detail(id string) (Detail, error) {
	versions, err := collect[Version](s.db, "SELECT body FROM versions WHERE workflow=? ORDER BY version DESC", id)
	if err != nil {
		return Detail{}, err
	}
	if len(versions) == 0 {
		return Detail{}, sql.ErrNoRows
	}
	runs, err := collect[Summary](s.db, "SELECT summary FROM runs WHERE workflow=? ORDER BY rowid DESC", id)
	return Detail{versions, runs}, err
}

func (s *Service) Run(id string) (Run, error) {
	r, err := loadRun(s.db, id)
	r.CanRepair = err == nil && r.canRepair()
	if err == nil && r.Status == "running" && r.active() {
		if a := s.progress(id).Snapshot(); a != nil && a.AttemptID == r.last().ID {
			r.Activity = a
		}
	}
	return r, err
}

// RunLatest returns the run with only the latest iteration populated in full.
// Earlier iterations are compacted with AttemptCount, HasHandoff and Compacted.
func (s *Service) RunLatest(id string) (Run, error) {
	r, err := s.Run(id)
	if err != nil || len(r.Iterations) <= 1 {
		return r, err
	}
	for i := range len(r.Iterations) - 1 {
		it := &r.Iterations[i]
		it.AttemptCount = len(it.Attempts)
		it.HasHandoff = it.Handoff != ""
		it.Compacted = true
		it.Attempts = nil
		it.Handoff = ""
	}
	return r, nil
}

// RunIteration returns one full historical or current iteration by 1-based number.
func (s *Service) RunIteration(id string, number int) (Iteration, error) {
	r, err := loadRun(s.db, id)
	if err != nil {
		return Iteration{}, err
	}
	if number < 1 || number > len(r.Iterations) {
		return Iteration{}, sql.ErrNoRows
	}
	return r.Iterations[number-1], nil
}
func loadRun(db reader, id string) (Run, error) {
	var b string
	var digest []byte
	var owner sql.NullString
	err := db.QueryRow("SELECT body,digest,owner FROM runs WHERE id=?", id).Scan(&b, &digest, &owner)
	if err != nil {
		return Run{}, err
	}
	sum := sha256.Sum256([]byte(b))
	if !slices.Equal(sum[:], digest) {
		return Run{}, damaged
	}
	r, err := decode[Run](b)
	if err != nil || r.ID != id || r.Iteration < 1 || r.Iteration != len(r.Iterations) || r.Index < 0 || r.Index > len(r.Definition.Nodes) || owner.Valid == r.terminal() || Validate(r.Definition) != nil {
		return Run{}, damaged
	}
	if b := r.Budget; b != nil && (!r.Definition.Cycle || !b.valid() || r.Iteration > b.Iterations || r.RepairsUsed < 0 || r.RepairsUsed > b.Repairs) {
		return Run{}, damaged
	}
	return r, nil
}

// Record the transition, release of ownership and notification in one commit.
func persist(tx *sql.Tx, r *Run, event string) error {
	r.Activity = nil
	r.UpdatedAt = stamp()
	body, err := json.Marshal(r)
	if err != nil {
		return err
	}
	summary, err := json.Marshal(r.Summary)
	if err != nil {
		return err
	}
	digest := sha256.Sum256(body)
	res, err := tx.Exec("UPDATE runs SET body=?,summary=?,digest=?,owner=CASE WHEN ? THEN NULL ELSE owner END WHERE id=?", string(body), string(summary), digest[:], r.terminal(), r.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return damaged
	}
	if event != "" {
		_, err = tx.Exec("INSERT INTO events(id,run,project,state,at) VALUES(?,?,?,?,?)", rand.Text(), r.ID, r.ProjectID, event, r.UpdatedAt)
		if err == nil {
			_, err = tx.Exec("DELETE FROM events WHERE seq <= (SELECT max(seq)-1024 FROM events)")
		}
	}
	return err
}

func (s *Service) update(id string, fn func(*sql.Tx, *Run) error) (Run, error) {
	var r Run
	err := sqlitemigrate.WithTransaction(context.Background(), s.db, func(tx *sql.Tx) error {
		var err error
		r, err = loadRun(tx, id)
		if err != nil {
			return err
		}
		before := r.Status
		handoff := r.current().Handoff
		if err := fn(tx, &r); err != nil {
			return err
		}
		event := ""
		if before != r.Status {
			event = r.Status
		} else if handoff == "" && r.current().Handoff != "" {
			event = "iteration"
		}
		return persist(tx, &r, event)
	})
	if err == nil {
		s.notifyRun(id)
	}
	return r, err
}

func (r *Run) current() *Iteration { return &r.Iterations[len(r.Iterations)-1] }
func (r *Run) last() *Attempt {
	a := r.current().Attempts
	if len(a) == 0 {
		return nil
	}
	return &a[len(a)-1]
}
func (r *Run) terminal() bool {
	return slices.Contains([]string{"failed", "completed", "cancelled", "stopped"}, r.Status)
}
func (r *Run) transition(status, reason string) {
	r.Status = status
	r.Reason = reason
	r.History = append(r.History, fmt.Sprintf("%s · %s · %s", stamp(), status, reason))
}

func (s *Service) Summary(id string) (Summary, error) {
	// Keep polling independent of the full run body. If execution changes
	// during this query, wait until the next poll to show the new activity.
	live := s.progress(id)
	var b string
	if err := s.db.QueryRow("SELECT summary FROM runs WHERE id=?", id).Scan(&b); err != nil {
		return Summary{}, err
	}
	v, err := decode[Summary](b)
	if err == nil && v.Status == "running" && live != nil && live == s.progress(id) {
		v.Activity = live.Snapshot()
	}
	return v, err
}
