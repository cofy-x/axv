package server

import (
	"context"
	"github.com/cofy-x/axv/apps/server/internal/workflows"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/codex"
	"github.com/cofy-x/axv/apps/server/internal/compute/gateway"
	"github.com/cofy-x/axv/apps/server/internal/githubreview"
	"github.com/cofy-x/axv/apps/server/internal/notifications"
	notificationevent "github.com/cofy-x/axv/apps/server/internal/notifications/event"
)

func workstationNotifications(ctx context.Context, home string, agents *codex.Manager, compute *gateway.Gateway, reviews *githubreview.Service, flows *workflows.Service) (*notifications.Manager, error) {
	sources := []notifications.Source{
		{Name: "codex", Read: agents.NotificationSources},
		{Name: "vm-codex", Read: compute.VMCodexNotificationSources},
		{Name: "compute", Read: func(ctx context.Context, cursors map[string]uint64) ([]notificationevent.Batch, error) {
			if !compute.HasNotificationSource() {
				for key := range cursors {
					if strings.HasPrefix(key, "compute:") {
						return nil, notifications.ErrMissing
					}
				}
				return nil, nil
			}
			// Discover the currently verified host before applying its own checkpoint.
			// A checkpoint from another host can never skip this host's retained events.
			batch, err := compute.NotificationEvents(ctx, 0)
			if err != nil {
				return nil, err
			}
			if after := cursors[batch.SourceID]; after != 0 {
				original := batch
				batch, err = compute.NotificationEvents(ctx, after)
				if err == nil && (batch.SourceID != original.SourceID || batch.StoreID != original.StoreID) {
					return nil, notifications.ErrConflict
				}
			}
			if err != nil {
				return nil, err
			}
			return []notificationevent.Batch{batch}, nil
		}},
	}
	if flows != nil {
		sources = append(sources, notifications.Source{Name: "workflows", Read: flows.NotificationSources})
	}
	if reviews != nil {
		sources = append(sources, notifications.Source{Name: "github-review", Read: reviews.NotificationSources})
	}
	return notifications.Open(ctx, notifications.Options{
		Home:    home,
		Sources: sources,
		Resolve: func(ctx context.Context, target notificationevent.Target) (notificationevent.Resolution, error) {
			switch target.Kind {
			case "codex":
				if target.MachineID != "" {
					return compute.ResolveVMCodexNotification(ctx, target)
				}
				return agents.ResolveNotification(ctx, target)
			case "workflow":
				return flows.ResolveNotification(ctx, target)
			case "task":
				return compute.ResolveNotification(ctx, target)
			case "github_review":
				if reviews == nil {
					return notificationevent.Resolution{Target: target}, nil
				}
				return reviews.ResolveNotification(ctx, target)
			default:
				return notificationevent.Resolution{Target: target}, nil
			}
		},
	})
}
