//go:build !linux

package guest

import (
	"context"

	"github.com/cofy-x/axv/apps/server/internal/codex/vmproxy"
)

type guestProxyBridge struct{}

type proxySessionSettings struct {
	env         []string
	config      []string
	historyHome string
}

func (b *guestProxyBridge) probeInfo(context.Context) (vmproxy.HealthInfo, bool) {
	return vmproxy.HealthInfo{}, false
}

func (b *guestProxyBridge) sessionSettings(context.Context, string) proxySessionSettings {
	return proxySessionSettings{}
}

func (b *guestProxyBridge) close() {}
