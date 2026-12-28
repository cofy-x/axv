package codex

import "github.com/cofy-x/axv/apps/server/internal/agent"

// ProviderMetadata reports Codex capabilities under the shared coding-agent contract.
func ProviderMetadata() agent.Provider {
	return agent.Descriptor{
		ProviderID: agent.ProviderCodex,
		Name:       "Codex",
		Caps: agent.Capabilities{
			HostExecution:  true,
			VMExecution:    true,
			ZeroCredProxy:  true,
			Continuation:   true,
			ActivityEvents: true,
		},
	}
}
