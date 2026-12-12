// Package termsize defines the supported cell dimensions of AXV terminals.
package termsize

import (
	"net/url"
	"strconv"
)

const (
	DefaultCols = 80
	DefaultRows = 24
)

// Valid reports whether a terminal can use the requested cell dimensions.
func Valid(cols, rows int) bool {
	return cols >= 2 && cols <= 500 && rows >= 1 && rows <= 200
}

// FromQuery accepts only single-valued cols and rows. Endpoints handle their
// own non-size parameters before passing the remaining query here.
func FromQuery(query url.Values) (int, int, bool) {
	cols, rows := DefaultCols, DefaultRows
	for key, values := range query {
		if len(values) != 1 {
			return 0, 0, false
		}
		n, err := strconv.Atoi(values[0])
		if err != nil {
			return 0, 0, false
		}
		switch key {
		case "cols":
			cols = n
		case "rows":
			rows = n
		default:
			return 0, 0, false
		}
	}
	return cols, rows, Valid(cols, rows)
}
