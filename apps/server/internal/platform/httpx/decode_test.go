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
			wantErr:     ErrNotJSONObject,
		},
		{
			name:        "array rejected when object required",
			contentType: "application/json",
			body:        `["axv"]`,
			wantErr:     ErrNotJSONObject,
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
			wantErr:     ErrTrailingJSON,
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
				if (tc.wantErr == ErrNotJSONObject || tc.wantErr == ErrTrailingJSON) && !errors.Is(err, ErrInvalidJSON) {
					t.Fatalf("DecodeJSON() error = %v, want ErrInvalidJSON", err)
				}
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

func TestDecodeErrorResponse(t *testing.T) {
	for _, tc := range []struct {
		err           error
		status        int
		code, message string
	}{
		{ErrContentType, 415, "invalid_content_type", "Use application/json."},
		{ErrBodyTooLarge, 400, "invalid_request", "Body rejected."},
		{ErrInvalidJSON, 400, "invalid_request", "Body rejected."},
		{ErrTrailingJSON, 400, "invalid_request", "Body rejected."},
	} {
		status, code, message := DecodeErrorResponse(tc.err, "invalid_request", "Body rejected.")
		if status != tc.status || code != tc.code || message != tc.message {
			t.Errorf("%v mapped to %d %q %q", tc.err, status, code, message)
		}
	}
}

func TestReadJSONBody(t *testing.T) {
	opts := DecodeOptions{
		MaxBytes:           32,
		RequireContentType: true,
		RequireUnicode:     true,
		RequireObject:      true,
	}
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`  {"ok":true}  `))
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	body, err := ReadJSONBody(httptest.NewRecorder(), req, opts)
	if err != nil {
		t.Fatalf("ReadJSONBody() unexpected error = %v", err)
	}
	if string(body) != `{"ok":true}` {
		t.Fatalf("ReadJSONBody() = %q, want trimmed JSON object", body)
	}

	nilReq := httptest.NewRequest(http.MethodPost, "/", nil)
	nilReq.Body = nil
	nilReq.Header.Set("Content-Type", "application/json")
	if _, err := ReadJSONBody(httptest.NewRecorder(), nilReq, opts); !errors.Is(err, ErrInvalidJSON) {
		t.Fatalf("ReadJSONBody(nil body) = %v, want ErrInvalidJSON", err)
	}
}

func TestDecodeJSONAllowEmptyObjectCases(t *testing.T) {
	type payload struct {
		Include bool `json:"include"`
	}
	opts := DecodeOptions{
		MaxBytes:           64,
		RequireContentType: true,
		RequireUnicode:     true,
		RequireObject:      true,
		AllowEmptyObject:   true,
	}

	// 1. Nil body with omitted Content-Type yields zero-value object.
	nilReq := httptest.NewRequest(http.MethodPost, "/", nil)
	nilReq.Body = nil
	var dst payload
	if err := DecodeJSON(httptest.NewRecorder(), nilReq, &dst, opts); err != nil || dst.Include {
		t.Fatalf("nil body failed: %v %+v", err, dst)
	}

	// 2. Empty body with explicit wrong Content-Type MUST still fail with ErrContentType.
	wrongEmpty := httptest.NewRequest(http.MethodPost, "/", http.NoBody)
	wrongEmpty.Header.Set("Content-Type", "text/plain")
	if err := DecodeJSON(httptest.NewRecorder(), wrongEmpty, &dst, opts); !errors.Is(err, ErrContentType) {
		t.Fatalf("empty body with text/plain = %v, want ErrContentType", err)
	}

	// 3. Non-empty body without Content-Type MUST fail with ErrContentType.
	missingCT := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"include":true}`))
	if err := DecodeJSON(httptest.NewRecorder(), missingCT, &dst, opts); !errors.Is(err, ErrContentType) {
		t.Fatalf("non-empty body without Content-Type = %v, want ErrContentType", err)
	}

	// 4. Whitespace-only body is not treated as empty and fails with ErrInvalidJSON.
	wsReq := httptest.NewRequest(http.MethodPost, "/", strings.NewReader("   "))
	wsReq.Header.Set("Content-Type", "application/json")
	if err := DecodeJSON(httptest.NewRecorder(), wsReq, &dst, opts); !errors.Is(err, ErrInvalidJSON) {
		t.Fatalf("whitespace body = %v, want ErrInvalidJSON", err)
	}

	// 5. Valid JSON object decodes normally.
	okReq := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"include":true}`))
	okReq.Header.Set("Content-Type", "application/json")
	if err := DecodeJSON(httptest.NewRecorder(), okReq, &dst, opts); err != nil || !dst.Include {
		t.Fatalf("valid JSON failed: %v %+v", err, dst)
	}
}
