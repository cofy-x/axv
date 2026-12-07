package codex

import "github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"

// Options contains resolved inputs supplied by the desktop composition root.
// Codex does not resolve profiles or depend on desktop listener configuration.
type Options struct {
	DataDir          string
	ProfileHome      string
	ConfigPath       string
	WorkspaceDir     string
	ProxyURL         string
	TmuxSocket       string
	RunnerExecutable string
	RunnerSubcommand string
	DefaultFullAuto  bool
	ExtraEnv         func() []string
	ExtraConfig      func() []string
	HistoryHome      func() string
	Logger           *diagnostics.Logger
}
