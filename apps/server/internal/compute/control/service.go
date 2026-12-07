package control

import (
	"context"
	"database/sql"
	"embed"
	"maps"
	"runtime"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	controlstore "github.com/cofy-x/axv/apps/server/internal/compute/control/internal/store"
	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

const databaseApplicationID = controlstore.DatabaseApplicationID

type Store = controlstore.Store

type operationRecord = controlstore.OperationRecord

// OpenStore opens or initializes compute.sqlite in dir.
func OpenStore(dir string) (*Store, error) {
	return controlstore.Open(dir, migrationFiles)
}

func encode(v any) string { return controlstore.Encode(v) }

func writeCatalog(ctx context.Context, tx *sql.Tx, id, kind string, value any, diskGiB int64) error {
	return controlstore.WriteCatalog(ctx, tx, id, kind, value, diskGiB)
}

// Options supplies the controller's owned store, fixed configuration, and drivers.
// The host keeps the store open until Run and all request handlers have stopped.
type Options struct {
	Logger  *diagnostics.Logger
	Config  compute.Config
	Store   *Store
	Drivers map[string]compute.Driver
	OnReady func()
}

// NewService captures the provider registry before serving requests. Drivers own
// their runtime state; later changes to the supplied map do not retarget commands.
func NewService(options Options) *Service {
	return &Service{Logger: options.Logger, config: options.Config, store: options.Store, drivers: maps.Clone(options.Drivers), onReady: options.OnReady}
}

// DataDir returns the compute host's owned data directory.
func (s *Service) DataDir() string {
	return s.config.DataDir
}

// MachineArch returns the target guest architecture for an image, defaulting to runtime.GOARCH.
func (s *Service) MachineArch(ctx context.Context, imageID, provider string) string {
	if image, err := s.resolveImage(ctx, imageID, provider); err == nil && image.Arch != "" {
		return image.Arch
	}
	return runtime.GOARCH
}
