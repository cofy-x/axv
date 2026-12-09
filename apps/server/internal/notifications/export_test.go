package notifications

import (
	"testing"

	notificationevent "github.com/cofy-x/axv/apps/server/internal/notifications/event"
)

func OpenTest(t *testing.T, options Options) *Manager {
	return openNotificationTest(t, options)
}

func EnableTest(t *testing.T, m *Manager) {
	enableNotificationTest(t, m)
}

func (m *Manager) InjectTestBatch(batch notificationevent.Batch) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := clone(m.state)
	m.ingest(&next, batch)
	return m.save(next)
}

func (m *Manager) StatePath() string {
	return m.path
}
