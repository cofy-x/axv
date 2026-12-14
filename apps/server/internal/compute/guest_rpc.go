package compute

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/jsonunicode"
)

// GuestJSONOptions configures a single authenticated JSON RPC over a VM's
// private guest transport. Calls never follow redirects and never retry.
type GuestJSONOptions struct {
	Method                string
	Path                  string
	Timeout               time.Duration
	MaxBytes              int64
	AcceptedStatuses      []int
	DisallowUnknownFields bool
	TokenError            string
	TransportError        string
	ResponseError         string
	DecodeError           string
	// MapError optionally translates structured non-2xx guest errors.
	MapError func(status int, problem Error) error
}

// DoGuestJSON executes one authenticated, bounded JSON request against a VM's
// guest service over its private transport.
func DoGuestJSON(ctx context.Context, m Machine, d Driver, opts GuestJSONOptions, input, output any) error {
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			return err
		}
		body = bytes.NewReader(data)
	}
	token, err := d.GuestToken(m)
	if err != nil {
		if opts.TokenError != "" {
			return Problem("guest_unavailable", "%s", opts.TokenError)
		}
		return err
	}
	method := opts.Method
	if method == "" {
		method = http.MethodPost
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	maxBytes := opts.MaxBytes
	if maxBytes <= 0 {
		maxBytes = 1 << 20
	}
	accepted := opts.AcceptedStatuses
	if len(accepted) == 0 {
		accepted = []int{http.StatusOK}
	}

	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	transport := GuestTransport(m, d)
	defer transport.CloseIdleConnections()
	req, err := http.NewRequestWithContext(reqCtx, method, "http://guest"+opts.Path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if input != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	res, err := client.Do(req)
	if err != nil {
		if opts.TransportError != "" {
			return Problem("guest_unavailable", "%s", opts.TransportError)
		}
		return err
	}
	defer res.Body.Close()

	if !slices.Contains(accepted, res.StatusCode) {
		var problem Error
		errData, readErr := io.ReadAll(io.LimitReader(res.Body, 64<<10))
		if readErr != nil || !jsonunicode.Valid(errData) || json.Unmarshal(errData, &problem) != nil || problem.Code == "" || problem.Message == "" {
			if opts.ResponseError != "" {
				return Problem("guest_unavailable", opts.ResponseError, res.StatusCode)
			}
			return Problem("guest_unavailable", "The guest returned an invalid error response (HTTP %d).", res.StatusCode)
		}
		if opts.MapError != nil {
			return opts.MapError(res.StatusCode, problem)
		}
		return &problem
	}

	data, err := io.ReadAll(io.LimitReader(res.Body, maxBytes+1))
	if err != nil || int64(len(data)) > maxBytes || !jsonunicode.Valid(data) {
		if opts.DecodeError != "" {
			return Problem("guest_unavailable", "%s", opts.DecodeError)
		}
		return Problem("guest_unavailable", "The guest response was incomplete or invalid.")
	}
	if output == nil {
		return nil
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	if opts.DisallowUnknownFields {
		decoder.DisallowUnknownFields()
	}
	if decoder.Decode(output) != nil || decoder.Decode(new(any)) != io.EOF {
		if opts.DecodeError != "" {
			return Problem("guest_unavailable", "%s", opts.DecodeError)
		}
		return Problem("guest_unavailable", "The guest returned invalid JSON data.")
	}
	return nil
}
