package httpapi

import (
	"errors"
	"log"
	"net/http"

	"github.com/cofy-x/axv/apps/server/internal/httpx"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

func write(w http.ResponseWriter, status int, value any) {
	httpx.WriteJSON(w, status, value)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	httpx.WriteError(w, status, code, message)
}

func fail(w http.ResponseWriter, err error) {
	var e *storage.Error
	if errors.As(err, &e) {
		if status := storageErrorStatus(e.Code); status != http.StatusInternalServerError {
			writeError(w, status, e.Code, e.Message)
			return
		}
	}
	log.Printf("request failed: %v", err)
	writeError(w, http.StatusInternalServerError, "internal_error", "The operation could not be saved. Please try again.")
}

// storageErrorStatus keeps protocol choices at the HTTP boundary. Unknown errors
// remain internal failures until their public response has been defined here.
func storageErrorStatus(code string) int {
	switch code {
	case "invalid_wallpaper", "invalid_client", "invalid_layout":
		return http.StatusBadRequest
	default:
		return http.StatusInternalServerError
	}
}

func respond(w http.ResponseWriter, value any, err error) {
	if err != nil {
		fail(w, err)
		return
	}
	write(w, http.StatusOK, value)
}

func decode(w http.ResponseWriter, r *http.Request, value any) bool {
	err := httpx.DecodeJSON(w, r, value, httpx.DecodeOptions{
		MaxBytes:           8 << 20,
		RequireContentType: true,
	})
	if err != nil {
		status, code, message := httpx.DecodeErrorResponse(err, "invalid_json", "The request body is not valid JSON.")
		httpx.WriteError(w, status, code, message)
		return false
	}
	return true
}
