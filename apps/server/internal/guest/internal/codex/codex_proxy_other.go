//go:build !linux

package codex

import (
	"context"

	"github.com/cofy-x/axv/apps/server/internal/codex/vmproxy"
)

type guestProxyBridge struct{}

type ProxySessionSettings struct {
	Env         []string
	Config      []string
	HistoryHome string
}

func (b *guestProxyBridge) probeInfo(context.Context) (vmproxy.HealthInfo, bool) {
	return vmproxy.HealthInfo{}, false
}

func (b *guestProxyBridge) sessionSettings(context.Context, string) ProxySessionSettings {
	return ProxySessionSettings{}
}

func (b *guestProxyBridge) close() {}
