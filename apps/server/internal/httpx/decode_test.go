package httpx

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDecodeJSONValidationCases(t *testing.T) {
	type payload struct {
		Name string `json:"name"`
	}

	opts := DecodeOptions{
		MaxBytes:           64,
		RequireContentType: true,
		RequireUnicode:     true,
		RequireObject:      true,
	}

	tests := []struct {
		name        string
		contentType string
		body        string
		wantErr     error
		wantName    string
	}{
		{
			name:        "valid object",
			contentType: "application/json; charset=utf-8",
			body:        `{"name":"axv"}`,
			wantName:    "axv",
		},
		{
			name:        "missing content type",
			contentType: "",
			body:        `{"name":"axv"}`,
			wantErr:     ErrContentType,
		},
		{
			name:        "wrong content type",
			contentType: "text/plain",
			body:        `{"name":"axv"}`,
			wantErr:     ErrContentType,
		},
		{
			name:        "body too large",
			contentType: "application/json",
			body:        `{"name":"` + strings.Repeat("a", 80) + `"}`,
			wantErr:     ErrBodyTooLarge,
		},
		{
			name:        "unpaired surrogate",
			contentType: "application/json",
			body:        `{"name":"\uD800"}`,
			wantErr:     ErrInvalidJSON,
		},
		{
			name:        "null literal rejected when object required",
			contentType: "application/json",
			body:        `null`,
			wantErr:     ErrInvalidJSON,
		},
		{
			name:        "array rejected when object required",
			contentType: "application/json",
			body:        `["axv"]`,
			wantErr:     ErrInvalidJSON,
		},
		{
			name:        "unknown field rejected",
			contentType: "application/json",
			body:        `{"name":"axv","extra":1}`,
			wantErr:     ErrInvalidJSON,
		},
		{
			name:        "trailing token rejected",
			contentType: "application/json",
			body:        `{"name":"axv"}{"name":"other"}`,
			wantErr:     ErrInvalidJSON,
		},
		{
			name:        "empty body rejected",
			contentType: "application/json",
			body:        "   ",
			wantErr:     ErrInvalidJSON,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(tc.body))
			if tc.contentType != "" {
				req.Header.Set("Content-Type", tc.contentType)
			}
			rec := httptest.NewRecorder()
			var dst payload
			err := DecodeJSON(rec, req, &dst, opts)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("DecodeJSON() error = %v, want errors.Is(_, %v)", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("DecodeJSON() unexpected error = %v", err)
			}
			if dst.Name != tc.wantName {
				t.Fatalf("dst.Name = %q, want %q", dst.Name, tc.wantName)
			}
		})
	}
}
