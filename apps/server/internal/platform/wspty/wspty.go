// Package wspty provides shared WebSocket terminal control framing, bounded
// input queuing, and heartbeat helpers for host, Codex, and guest PTY endpoints.
package wspty

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"time"

	"github.com/coder/websocket"
	"github.com/cofy-x/axv/apps/server/internal/platform/termsize"
)

const (
	MinScroll = -200
	MaxScroll = 200

	DefaultMaxMessageBytes = 32 << 10
	DefaultPingInterval    = 20 * time.Second
)

var (
	ErrInvalidControl  = errors.New("invalid terminal control frame")
	ErrTrailingControl = errors.New("trailing data after terminal control frame")
	ErrInvalidResize   = errors.New("invalid terminal resize dimensions")
	ErrInvalidScroll   = errors.New("invalid terminal scroll offset")
	ErrInputQueueFull  = errors.New("terminal input queue full")
)

// ControlFrame holds one validated terminal resize or scroll control message.
type ControlFrame struct {
	Cols   int
	Rows   int
	Scroll *int
}

// DecodeControl parses and validates a single JSON terminal control message.
func DecodeControl(data []byte, allowScroll bool) (ControlFrame, error) {
	var raw struct {
		Resize []int `json:"resize"`
		Scroll *int  `json:"scroll"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&raw); err != nil {
		return ControlFrame{}, ErrInvalidControl
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return ControlFrame{}, ErrTrailingControl
	}
	if raw.Scroll != nil {
		if !allowScroll {
			return ControlFrame{}, ErrInvalidControl
		}
		if raw.Resize != nil || *raw.Scroll < MinScroll || *raw.Scroll > MaxScroll {
			return ControlFrame{}, ErrInvalidScroll
		}
		return ControlFrame{Scroll: raw.Scroll}, nil
	}
	if len(raw.Resize) != 2 || !termsize.Valid(raw.Resize[0], raw.Resize[1]) {
		return ControlFrame{}, ErrInvalidResize
	}
	return ControlFrame{Cols: raw.Resize[0], Rows: raw.Resize[1]}, nil
}

// WriteMessage writes one WebSocket frame under a bounded timeout derived from ctx.
func WriteMessage(ctx context.Context, conn *websocket.Conn, timeout time.Duration, kind websocket.MessageType, data []byte) error {
	deadline, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	return conn.Write(deadline, kind, data)
}

// WriteControl marshals value as JSON and sends it as a WebSocket text frame.
func WriteControl(ctx context.Context, conn *websocket.Conn, timeout time.Duration, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return WriteMessage(ctx, conn, timeout, websocket.MessageText, data)
}

// Enqueue submits frame to queue immediately when space is available, or waits
// up to wait before returning ErrInputQueueFull.
func Enqueue[T any](ctx context.Context, queue chan<- T, frame T, wait time.Duration) error {
	select {
	case queue <- frame:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	default:
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case queue <- frame:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return ErrInputQueueFull
	}
}

// Ping sends one WebSocket ping bounded by timeout.
func Ping(ctx context.Context, conn *websocket.Conn, timeout time.Duration) error {
	pingCtx, done := context.WithTimeout(ctx, timeout)
	defer done()
	return conn.Ping(pingCtx)
}

// StartPing periodically pings conn until ctx is canceled or a ping fails.
// When a ping fails while ctx is active, onFailure is invoked if non-nil.
func StartPing(ctx context.Context, conn *websocket.Conn, interval, timeout time.Duration, onFailure func()) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := Ping(ctx, conn, timeout); err != nil {
					if onFailure != nil {
						onFailure()
					}
					return
				}
			}
		}
	}()
	return done
}

// CloseOnCancel closes conn immediately when ctx is canceled and returns a
// channel closed once the watcher goroutine exits.
func CloseOnCancel(ctx context.Context, conn *websocket.Conn) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		<-ctx.Done()
		_ = conn.CloseNow()
	}()
	return done
}
