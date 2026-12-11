package httpx

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"

	"github.com/cofy-x/axv/apps/server/internal/platform/jsonunicode"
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
	AllowEmptyObject   bool
}

// ReadJSONBody validates Content-Type, reads up to DecodeOptions.MaxBytes, and
// verifies optional Unicode and JSON-object prefix invariants before returning
// trimmed JSON bytes.
func ReadJSONBody(w http.ResponseWriter, r *http.Request, opts DecodeOptions) ([]byte, error) {
	rawContentType := r.Header.Get("Content-Type")
	if opts.RequireContentType && (rawContentType != "" || !opts.AllowEmptyObject) {
		media, _, err := mime.ParseMediaType(rawContentType)
		if err != nil || media != "application/json" {
			return nil, ErrContentType
		}
	}
	body := r.Body
	if body == nil || body == http.NoBody {
		if opts.AllowEmptyObject {
			return []byte("{}"), nil
		}
		return nil, ErrInvalidJSON
	}
	if opts.MaxBytes > 0 {
		body = http.MaxBytesReader(w, body, opts.MaxBytes)
	}
	data, err := io.ReadAll(body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return nil, ErrBodyTooLarge
		}
		return nil, fmt.Errorf("%w: %v", ErrInvalidJSON, err)
	}
	if len(data) == 0 && opts.AllowEmptyObject {
		return []byte("{}"), nil
	}
	if opts.RequireContentType && rawContentType == "" {
		return nil, ErrContentType
	}
	if opts.RequireUnicode && !jsonunicode.Valid(data) {
		return nil, fmt.Errorf("%w: invalid unicode escape or surrogate", ErrInvalidJSON)
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil, ErrInvalidJSON
	}
	if opts.RequireObject && trimmed[0] != '{' {
		return nil, ErrNotJSONObject
	}
	return trimmed, nil
}

// DecodeJSON reads and decodes one JSON value from r into dst with unknown
// fields rejected and optional Content-Type, Unicode, size, and object checks.
func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any, opts DecodeOptions) error {
	trimmed, err := ReadJSONBody(w, r, opts)
	if err != nil {
		return err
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
