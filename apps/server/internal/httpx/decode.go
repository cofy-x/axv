package httpx

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"

	"github.com/cofy-x/axv/apps/server/internal/jsonunicode"
)

var (
	// ErrContentType reports a missing or non-JSON Content-Type request header.
	ErrContentType = errors.New("application/json Content-Type is required")
	// ErrBodyTooLarge reports a request body exceeding DecodeOptions.MaxBytes.
	ErrBodyTooLarge = errors.New("request body exceeds size limit")
	// ErrInvalidJSON reports malformed, trailing, non-object, unknown-field, or unpaired-surrogate JSON input.
	ErrInvalidJSON = errors.New("invalid JSON request body")
	// ErrNotJSONObject reports a value that does not start with an object.
	ErrNotJSONObject = fmt.Errorf("%w: expected a JSON object", ErrInvalidJSON)
	// ErrTrailingJSON reports non-whitespace after the first decoded value.
	ErrTrailingJSON = fmt.Errorf("%w: trailing tokens after JSON value", ErrInvalidJSON)
)

// DecodeErrorResponse maps a failed decode for endpoints that use the standard
// media-type response and a single bad-request response for all body errors.
func DecodeErrorResponse(err error, bodyCode, bodyMessage string) (status int, code, message string) {
	if errors.Is(err, ErrContentType) {
		return http.StatusUnsupportedMediaType, "invalid_content_type", "Use application/json."
	}
	return http.StatusBadRequest, bodyCode, bodyMessage
}

// DecodeOptions configures strict HTTP JSON body decoding.
type DecodeOptions struct {
	MaxBytes           int64
	RequireContentType bool
	RequireUnicode     bool
	RequireObject      bool
}

// DecodeJSON reads and decodes one JSON value from r into dst with unknown
// fields rejected and optional Content-Type, Unicode, size, and object checks.
func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any, opts DecodeOptions) error {
	if opts.RequireContentType {
		media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || media != "application/json" {
			return ErrContentType
		}
	}
	body := r.Body
	if body == nil {
		return ErrInvalidJSON
	}
	if opts.MaxBytes > 0 {
		body = http.MaxBytesReader(w, body, opts.MaxBytes)
	}
	data, err := io.ReadAll(body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return ErrBodyTooLarge
		}
		return fmt.Errorf("%w: %v", ErrInvalidJSON, err)
	}
	if opts.RequireUnicode && !jsonunicode.Valid(data) {
		return fmt.Errorf("%w: invalid unicode escape or surrogate", ErrInvalidJSON)
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return ErrInvalidJSON
	}
	if opts.RequireObject && trimmed[0] != '{' {
		return ErrNotJSONObject
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidJSON, err)
	}
	if decoder.Decode(new(any)) != io.EOF {
		return ErrTrailingJSON
	}
	return nil
}
