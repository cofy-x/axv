package control

import (
	"context"
	"maps"
	"runtime"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
)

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
