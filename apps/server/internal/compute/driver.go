package compute

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"time"

	guestproto "github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

// Runtime identifies a host and reports controller recovery without probing
// providers. Clients verify it on the same connection used for their request.
type Runtime struct {
	Ready                bool   `json:"ready"`
	HostID               string `json:"hostId"`
	ProtocolVersion      int    `json:"protocolVersion"`
	ConfigFingerprint    string `json:"configFingerprint"`
	VMCodexNotifications bool   `json:"vmCodexNotifications,omitempty"`
}

type Configurer interface {
	Configure(context.Context, Machine, Spec, Volume) error
}

type ForceStopper interface {
	ForceStop(context.Context, Machine) error
}

type VolumeCopier interface {
	CopyVolume(context.Context, Volume, Volume) error
}

type VolumeDriver interface {
	VolumeCopier
	EnsureVolume(context.Context, Volume) error
	ResizeVolume(context.Context, Volume, int64) error
	AttachVolume(context.Context, Machine, Volume) error
}

// Driver methods must be idempotent and inspect ownership before any mutation.
// An observation error means unknown, never stopped. Delete must retain volumes.
type Driver interface {
	Probe(context.Context) Capability
	Ensure(context.Context, Machine, Image, Volume) error
	Start(context.Context, Machine, Image, Volume) error
	Stop(context.Context, Machine) error
	Delete(context.Context, Machine) error
	DeleteVolume(context.Context, Volume) error
	Inspect(context.Context, Machine) (Observation, error)
	DialGuest(context.Context, Machine) (net.Conn, error)
	GuestToken(Machine) (string, error)
}

type GuestPreparer interface {
	PrepareGuest(context.Context, Machine, Image, Volume) error
}

// PackageSourceConfigurer runs only for an explicit maintenance operation.
type PackageSourceConfigurer interface {
	ConfigurePackageSource(context.Context, Machine, string) error
}

// NetworkReachabilityObserver optionally classifies guest IP addresses from the
// deployment host's network perspective.
type NetworkReachabilityObserver interface {
	GuestReachability(Machine, netip.Addr) guestproto.Reachability
}

func GuestTransport(m Machine, d Driver) *http.Transport {
	return &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return d.DialGuest(ctx, m) }, DisableKeepAlives: true, ResponseHeaderTimeout: 15 * time.Second}
}

func Health(ctx context.Context, m Machine, d Driver) (guestproto.Health, error) {
	var health guestproto.Health
	token, err := d.GuestToken(m)
	if err != nil {
		return health, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	transport := GuestTransport(m, d)
	defer transport.CloseIdleConnections()
	req, _ := http.NewRequestWithContext(ctx, "GET", "http://guest/v1/health", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := (&http.Client{Transport: transport}).Do(req)
	if err != nil {
		return health, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return health, fmt.Errorf("guest returned status %d", res.StatusCode)
	}
	if err = json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&health); err != nil {
		return health, err
	}
	if health.Version != guestproto.Version {
		return health, Problem("guest_incompatible", "Guest protocol %d is incompatible; this host requires protocol %d. Use a compatible image for guest enhancements.", health.Version, guestproto.Version)
	}
	if health.MachineID != m.ID {
		return health, Problem("guest_identity_mismatch", "Guest identity does not match the selected VM; verify this machine's image and initialization.")
	}
	return health, nil
}
