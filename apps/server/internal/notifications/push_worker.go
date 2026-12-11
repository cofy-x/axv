package notifications

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/notifications/webpush"
)

func pushReceiptIndex(events []Notification, eventID, subscriptionID string) (int, int) {
	for i, e := range events {
		if e.ID == eventID {
			for j, d := range e.PushDeliveries {
				if d.SubscriptionID == subscriptionID {
					return i, j
				}
			}
		}
	}
	return -1, -1
}
func pushSubscriber(p *pushDiskState, id string) *pushSubscriptionDisk {
	if p != nil {
		for i := range p.Subscriptions {
			if p.Subscriptions[i].ID == id {
				return &p.Subscriptions[i]
			}
		}
	}
	return nil
}

func (m *Manager) finishPushWithoutSend(storeID, eventID, subscriptionID, status, code string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.StoreID != storeID || m.failure != "" || m.completion != nil {
		return
	}
	next := clone(m.state)
	i, j := pushReceiptIndex(next.Events, eventID, subscriptionID)
	if i < 0 || !pushPending(next.Events[i].PushDeliveries[j]) {
		return
	}
	d := &next.Events[i].PushDeliveries[j]
	d.Status = status
	d.Error = code
	d.NextAttemptAt = nil
	_ = m.save(next)
}

type pushSendCandidate struct {
	storeID    string
	revision   uint64
	keyID      string
	event      Notification
	delivery   PushDelivery
	subscriber pushSubscriptionDisk
}

type pushSendLease struct {
	ttl        time.Duration
	privateKey string
	publicKey  string
	contact    string
	payload    []byte
	cancel     context.CancelFunc
	sendCtx    context.Context
}

// dispatchPush shares the existing sequential dispatcher and durable outbox.
// Each receipt belongs to one immutable subscription and VAPID generation.
func (m *Manager) dispatchPush(ctx context.Context) {
	candidate, ok := m.selectPushCandidate()
	if !ok {
		return
	}
	if !m.verifyPushTarget(ctx, candidate) {
		return
	}
	lease, ok := m.beginPushSend(ctx, candidate)
	if !ok {
		return
	}
	outcome := m.options.PushSender.Send(lease.sendCtx, candidate.subscriber.Subscription, lease.privateKey, lease.publicKey, lease.payload, lease.ttl, lease.contact)
	lease.cancel()
	m.applyPushOutcome(candidate.event.ID, candidate.subscriber.ID, outcome)
}

func (m *Manager) selectPushCandidate() (pushSendCandidate, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.WebPush == nil || m.failure != "" || m.completion != nil {
		return pushSendCandidate{}, false
	}
	next := clone(m.state)
	now := m.now()
	if expirePushReceipts(&next, now) && m.save(next) != nil {
		return pushSendCandidate{}, false
	}
	for _, e := range m.state.Events {
		for _, d := range e.PushDeliveries {
			if d.Status != "pending" && !(d.Status == "uncertain" && d.NextAttemptAt != nil) || d.Attempts >= maxAttempts || d.NextAttemptAt != nil && now.Before(*d.NextAttemptAt) {
				continue
			}
			sub := pushSubscriber(m.state.WebPush, d.SubscriptionID)
			if sub == nil || !sub.Enabled || d.KeyID != m.state.WebPush.KeyID {
				continue
			}
			if sub.NextSendAt != nil && now.Before(*sub.NextSendAt) {
				continue
			}
			return pushSendCandidate{
				storeID:    m.state.StoreID,
				revision:   m.state.WebPush.Revision,
				keyID:      m.state.WebPush.KeyID,
				event:      e,
				delivery:   d,
				subscriber: *sub,
			}, true
		}
	}
	return pushSendCandidate{}, false
}

func (m *Manager) verifyPushTarget(ctx context.Context, candidate pushSendCandidate) bool {
	if candidate.event.Kind == "test" {
		return true
	}
	request, cancel := context.WithTimeout(ctx, 10*time.Second)
	resolution, err := m.resolve(request, candidate.event.Target)
	cancel()
	if err != nil {
		return false
	}
	if !resolution.Available || waiting(candidate.event.Kind) && (!resolution.Current || resolution.State != candidate.event.State) || candidate.event.Kind == "task_unknown" && resolution.State != "unknown" {
		m.finishPushWithoutSend(candidate.storeID, candidate.event.ID, candidate.subscriber.ID, "superseded", "")
		return false
	}
	return true
}

func (m *Manager) beginPushSend(ctx context.Context, candidate pushSendCandidate) (pushSendLease, bool) {
	m.mu.Lock()
	p := m.state.WebPush
	if m.state.StoreID != candidate.storeID || p == nil || p.Revision != candidate.revision || p.KeyID != candidate.keyID || m.failure != "" || m.completion != nil {
		m.mu.Unlock()
		return pushSendLease{}, false
	}
	sub := pushSubscriber(p, candidate.subscriber.ID)
	if sub == nil || !sub.Enabled {
		m.mu.Unlock()
		return pushSendLease{}, false
	}
	next := clone(m.state)
	i, j := pushReceiptIndex(next.Events, candidate.event.ID, candidate.subscriber.ID)
	if i < 0 || !pushPending(next.Events[i].PushDeliveries[j]) || next.Events[i].PushDeliveries[j].Attempts != candidate.delivery.Attempts {
		m.mu.Unlock()
		return pushSendLease{}, false
	}
	if candidate.delivery.ExpiresAt.Sub(m.now()) < time.Second {
		m.mu.Unlock()
		m.finishPushWithoutSend(candidate.storeID, candidate.event.ID, candidate.subscriber.ID, "expired", "ttl_expired")
		return pushSendLease{}, false
	}
	next.Events[i].PushDeliveries[j].Status = "sending"
	next.Events[i].PushDeliveries[j].Attempts++
	next.Events[i].PushDeliveries[j].NextAttemptAt = nil
	if m.save(next) != nil {
		// A failed directory sync can follow publication. Restore the exact unsent
		// receipt before any later intake retries storage or another send.
		a, b := pushReceiptIndex(m.state.Events, candidate.event.ID, candidate.subscriber.ID)
		if a >= 0 && m.state.Events[a].PushDeliveries[b].Status == "sending" && m.state.Events[a].PushDeliveries[b].Attempts == candidate.delivery.Attempts+1 {
			recovery := clone(m.state)
			recovery.Events[a].PushDeliveries[b] = candidate.delivery
			m.completion = &recovery
		}
		m.mu.Unlock()
		return pushSendLease{}, false
	}
	ttl := candidate.delivery.ExpiresAt.Sub(m.now())
	if ttl < time.Second {
		m.mu.Unlock()
		m.finishPushWithoutSend(candidate.storeID, candidate.event.ID, candidate.subscriber.ID, "expired", "ttl_expired")
		return pushSendLease{}, false
	}
	if ttl > pushTTL {
		ttl = pushTTL
	}
	sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	m.pushSendCancel = cancel
	m.pushSendingID = candidate.subscriber.ID
	payload, _ := json.Marshal(struct {
		Version        int       `json:"version"`
		StoreID        string    `json:"storeId"`
		KeyID          string    `json:"keyId"`
		InstallationID string    `json:"installationId"`
		SubscriptionID string    `json:"subscriptionId"`
		NotificationID string    `json:"notificationId"`
		ExpiresAt      time.Time `json:"expiresAt"`
	}{1, candidate.storeID, candidate.keyID, candidate.subscriber.InstallationID, candidate.subscriber.ID, candidate.event.ID, candidate.delivery.ExpiresAt})
	lease := pushSendLease{
		ttl:        ttl,
		privateKey: p.PrivateKey,
		publicKey:  p.PublicKey,
		contact:    p.Contact,
		payload:    payload,
		cancel:     cancel,
		sendCtx:    sendCtx,
	}
	m.mu.Unlock()
	return lease, true
}

func (m *Manager) applyPushOutcome(eventID, subscriptionID string, outcome webpush.Outcome) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pushSendCancel = nil
	m.pushSendingID = ""
	next := clone(m.state)
	i, j := pushReceiptIndex(next.Events, eventID, subscriptionID)
	if i < 0 || next.Events[i].PushDeliveries[j].Status != "sending" {
		return
	}
	d := &next.Events[i].PushDeliveries[j]
	d.Error = ""
	d.NextAttemptAt = nil
	sub := pushSubscriber(next.WebPush, subscriptionID)
	switch outcome.Status {
	case webpush.Accepted:
		d.Status = "accepted"
	case webpush.Expired:
		d.Status = "expired"
		d.Error = "subscription_expired"
		expirePushSubscription(&next, sub, subscriptionID)
	case webpush.RateLimited:
		d.Status = "pending"
		d.Error = "rate_limited"
		retry := outcome.RetryAfter
		if retry < time.Minute {
			retry = time.Minute
		}
		if retry > 24*time.Hour {
			retry = 24 * time.Hour
		}
		at := m.now().Add(retry)
		if sub != nil {
			sub.NextSendAt = &at
			sub.Error = "rate_limited"
		}
		if d.Attempts < maxAttempts {
			d.NextAttemptAt = &at
		} else {
			d.Status = "failed"
		}
	case webpush.Uncertain:
		d.Status = "uncertain"
		d.Error = "response_uncertain"
		if d.Attempts < maxAttempts {
			at := m.now().Add(time.Duration(d.Attempts) * time.Minute)
			d.NextAttemptAt = &at
		}
	default:
		d.Status = "failed"
		d.Error = "provider_rejected"
	}
	if sub != nil && outcome.Status == webpush.Accepted {
		sub.Error = ""
		sub.NextSendAt = nil
	}
	if m.save(next) != nil {
		m.completion = &next
	}
}

func expirePushSubscription(next *diskState, sub *pushSubscriptionDisk, subscriptionID string) {
	if sub != nil {
		sub.Enabled = false
		sub.Status = "expired"
		sub.Error = "subscription_expired"
		sub.NextSendAt = nil
		sub.Subscription = webpush.Subscription{}
	}
	for a := range next.Events {
		for b := range next.Events[a].PushDeliveries {
			other := &next.Events[a].PushDeliveries[b]
			if other.SubscriptionID == subscriptionID && pushPending(*other) {
				other.Status = "expired"
				other.Error = "subscription_expired"
				other.NextAttemptAt = nil
			}
		}
	}
}
