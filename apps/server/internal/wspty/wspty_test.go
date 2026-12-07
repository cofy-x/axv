package wspty

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestValidSize(t *testing.T) {
	if !ValidSize(2, 1) || !ValidSize(500, 200) || !ValidSize(80, 24) {
		t.Fatal("expected boundary sizes to be valid")
	}
	for _, tc := range [][2]int{{1, 24}, {501, 24}, {80, 0}, {80, 201}} {
		if ValidSize(tc[0], tc[1]) {
			t.Fatalf("expected %v to be invalid", tc)
		}
	}
}

func TestDecodeControl(t *testing.T) {
	frame, err := DecodeControl([]byte(`{"resize":[120,40]}`), false)
	if err != nil || frame.Cols != 120 || frame.Rows != 40 || frame.Scroll != nil {
		t.Fatalf("unexpected resize decode: %+v, %v", frame, err)
	}

	scrollFrame, err := DecodeControl([]byte(`{"scroll":-15}`), true)
	if err != nil || scrollFrame.Scroll == nil || *scrollFrame.Scroll != -15 {
		t.Fatalf("unexpected scroll decode: %+v, %v", scrollFrame, err)
	}

	cases := []struct {
		name        string
		data        string
		allowScroll bool
		want        error
	}{
		{"unknown field", `{"resize":[80,24],"extra":1}`, false, ErrInvalidControl},
		{"trailing json", `{"resize":[80,24]}{"resize":[80,24]}`, false, ErrTrailingControl},
		{"bad size", `{"resize":[1,24]}`, false, ErrInvalidResize},
		{"scroll disallowed", `{"scroll":5}`, false, ErrInvalidControl},
		{"scroll out of range", `{"scroll":201}`, true, ErrInvalidScroll},
		{"scroll with resize", `{"resize":[80,24],"scroll":1}`, true, ErrInvalidScroll},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := DecodeControl([]byte(tc.data), tc.allowScroll); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
}

func TestEnqueue(t *testing.T) {
	queue := make(chan int, 1)
	if err := Enqueue(t.Context(), queue, 1, 50*time.Millisecond); err != nil {
		t.Fatalf("unexpected enqueue error: %v", err)
	}
	if err := Enqueue(t.Context(), queue, 2, 10*time.Millisecond); !errors.Is(err, ErrInputQueueFull) {
		t.Fatalf("got %v, want ErrInputQueueFull", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := Enqueue(ctx, queue, 3, 50*time.Millisecond); !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v, want context.Canceled", err)
	}
}
