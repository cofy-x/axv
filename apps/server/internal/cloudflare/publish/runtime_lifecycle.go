package publish

import (
	"errors"
	"net"
)

func (m *Manager) schedule(id string) {
	m.mu.Lock()
	if !m.workAllowedLocked(id) || m.workers[id] || m.retiring[id] != nil {
		m.mu.Unlock()
		return
	}
	m.workers[id] = true
	m.wg.Add(1)
	m.mu.Unlock()
	go func() {
		defer m.wg.Done()
		defer func() {
			m.mu.Lock()
			delete(m.workers, id)
			item := m.state.Records[id]
			again := m.retryPendingLocked(id, item)
			m.mu.Unlock()
			if again {
				m.schedule(id)
			}
		}()
		m.reconcile(id)
	}()
}

func (m *Manager) workAllowedLocked(id string) bool {
	item, exists := m.state.Records[id]
	return exists && !m.closed && m.ctx.Err() == nil && m.storageErr == nil && m.runtimeErrors[id] == "" && (!m.withdrawn[id] || item.Remove)
}

func (m *Manager) workAllowed(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.workAllowedLocked(id)
}

func (m *Manager) retire(id string) {
	m.mu.Lock()
	entry := m.detachLocked(id)
	m.mu.Unlock()
	m.finishRetirement(entry)
}

// detachLocked fences the original runtime before any journal write or wait.
// A replacement cannot start while that runtime still owns forwarding resources.
func (m *Manager) detachLocked(id string) *runtimeEntry {
	for host, e := range m.live {
		if e.id == id {
			e.closed = true
			e.cancel()
			delete(m.live, host)
			if m.retiring == nil {
				m.retiring = map[string]*runtimeEntry{}
			}
			m.retiring[id] = e
			return e
		}
	}
	return m.retiring[id]
}

func (m *Manager) retryPendingLocked(id string, item record) bool {
	return m.workAllowedLocked(id) && (item.Remove && item.Publication.State == "removing" || item.Publication.State == "provisioning" && item.Publication.Phase == "retry-original")
}

func (m *Manager) finishRetirement(entry *runtimeEntry) {
	if entry == nil {
		return
	}
	err := entry.close()
	m.mu.Lock()
	if m.retiring[entry.id] != entry {
		m.mu.Unlock()
		return
	}
	delete(m.retiring, entry.id)
	if err != nil {
		m.closeErr = errors.Join(m.closeErr, err)
		m.runtimeErrors[entry.id] = "The original publishing connection could not close cleanly. Restart AXV before changing its target."
	}
	again := m.retryPendingLocked(entry.id, m.state.Records[entry.id])
	m.mu.Unlock()
	if again {
		m.schedule(entry.id)
	}
}

func (e *runtimeEntry) close() error {
	e.once.Do(func() {
		e.cancel()
		e.manager.mu.Lock()
		connections := make([]net.Conn, 0, len(e.connections))
		for c := range e.connections {
			connections = append(connections, c)
		}
		e.manager.mu.Unlock()
		for _, c := range connections {
			if err := c.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
				e.closeErr = errors.Join(e.closeErr, err)
			}
		}
		e.wg.Wait()
		if e.target.Close != nil {
			e.target.Close()
		}
		if e.verifier != nil {
			e.verifier.Close()
		}
	})
	return e.closeErr
}
