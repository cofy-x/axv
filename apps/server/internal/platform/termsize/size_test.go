package termsize

import "testing"

func TestValid(t *testing.T) {
	if !Valid(2, 1) || !Valid(500, 200) || !Valid(80, 24) {
		t.Fatal("expected boundary sizes to be valid")
	}
	for _, tc := range [][2]int{{1, 24}, {501, 24}, {80, 0}, {80, 201}} {
		if Valid(tc[0], tc[1]) {
			t.Fatalf("expected %v to be invalid", tc)
		}
	}
}
