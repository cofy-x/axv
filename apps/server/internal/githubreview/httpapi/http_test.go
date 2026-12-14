package httpapi

import (
	"context"
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/ghcli"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
)

type stubBackend struct {
	snapshot reviewmodel.Snapshot
	snapErr  error
	runErr   error
	runCalls int
}

func (s *stubBackend) Snapshot(context.Context) (reviewmodel.Snapshot, error) {
	return s.snapshot, s.snapErr
}
func (s *stubBackend) ReadSnapshot(context.Context, bool) (reviewmodel.Snapshot, error) {
	return s.snapshot, s.snapErr
}
func (s *stubBackend) InboxPage(context.Context, reviewmodel.InboxView, string) (reviewmodel.InboxPage, error) {
	return reviewmodel.InboxPage{}, nil
}
func (s *stubBackend) ExactReviewJob(context.Context, reviewmodel.Target) (reviewmodel.ReviewJobView, error) {
	return reviewmodel.ReviewJobView{}, nil
}
func (s *stubBackend) ReviewVMReadiness(context.Context, string) reviewmodel.ReviewVMReadiness {
	return reviewmodel.ReviewVMReadiness{}
}
func (s *stubBackend) Configure(context.Context, reviewmodel.Config) error { return nil }
func (s *stubBackend) ComparisonDetail(context.Context, string) (reviewmodel.CandidateComparison, error) {
	return reviewmodel.CandidateComparison{}, nil
}
func (s *stubBackend) RequestComparison(context.Context, reviewmodel.ComparisonRequest) error {
	return nil
}
func (s *stubBackend) ApproveComparisonScenario(context.Context, reviewmodel.ApproveScenarioRequest) error {
	return nil
}
func (s *stubBackend) FollowCandidate(context.Context, reviewmodel.CandidateDecision) error {
	return nil
}
func (s *stubBackend) SaveCandidateCommentDraft(context.Context, reviewmodel.CandidateCommentDraftRequest, time.Time) error {
	return nil
}
func (s *stubBackend) SetCandidateCommentDraftReviewed(context.Context, reviewmodel.CandidateCommentDraftRequest, bool, time.Time) error {
	return nil
}
func (s *stubBackend) SaveCandidate(context.Context, reviewmodel.CandidateDecision) error { return nil }
func (s *stubBackend) RequestRun(context.Context) error {
	s.runCalls++
	return s.runErr
}
func (s *stubBackend) ReviewSelected(context.Context, reviewmodel.ReviewPRRequest, *reviewmodel.RetryRequest) (reviewmodel.SelectedReview, error) {
	return reviewmodel.SelectedReview{}, nil
}
func (s *stubBackend) ConfirmQuickTest(context.Context, reviewmodel.RetryRequest, string) error {
	return nil
}
func (s *stubBackend) ReviewLatest(context.Context, reviewmodel.RetryRequest) (reviewmodel.SelectedReview, error) {
	return reviewmodel.SelectedReview{}, nil
}
func (s *stubBackend) RetrySelectedTest(context.Context, reviewmodel.RetryRequest, int, string) error {
	return nil
}
func (s *stubBackend) RefreshChecks(context.Context, reviewmodel.RetryRequest) error { return nil }
func (s *stubBackend) RequestRetry(context.Context, reviewmodel.RetryRequest) error  { return nil }
func (s *stubBackend) Connect(context.Context, string) error                         { return nil }
func (s *stubBackend) Disconnect(context.Context, string) error                      { return nil }

func localReviewReq(method, target, body string) *http.Request {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:43210"
	req.Host = "127.0.0.1:8080"
	if method != http.MethodGet {
		req.Header.Set("Origin", "http://127.0.0.1:8080")
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

func remoteReviewReq(t *testing.T, method, target, body string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.RemoteAddr = "100.64.0.12:51000"
	req.Host = "desk.tail.ts.net"
	req.TLS = &tls.ConnectionState{}
	req.Header.Set("Origin", "https://desk.tail.ts.net")
	if method != http.MethodGet {
		req.Header.Set("Content-Type", "application/json")
	}
	authed, err := httpaccess.WithAuthenticatedRemote(req, "https://desk.tail.ts.net")
	if err != nil {
		t.Fatalf("authenticate remote request: %v", err)
	}
	return authed
}

func TestRegisterUnavailableMapsStoreAndVMRegistryErrors(t *testing.T) {
	mux := http.NewServeMux()
	RegisterUnavailable(mux, false)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, localReviewReq(http.MethodGet, Route, ""))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"github_review_unavailable"`) {
		t.Fatalf("expected 503 github_review_unavailable, got %d %s", rec.Code, rec.Body.String())
	}

	muxVM := http.NewServeMux()
	RegisterUnavailable(muxVM, true)
	rec = httptest.NewRecorder()
	muxVM.ServeHTTP(rec, localReviewReq(http.MethodGet, Route, ""))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"github_review_vm_registry_invalid"`) {
		t.Fatalf("expected 503 github_review_vm_registry_invalid, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestLocalOnlyAndRemoteRoutes(t *testing.T) {
	backend := &stubBackend{}
	mux := http.NewServeMux()
	New(backend).Register(mux)

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodPut, Route + "/config"},
		{http.MethodPost, Route + "/connect/github"},
		{http.MethodPost, Route + "/disconnect/codex"},
		{http.MethodPost, Route + "/approve-comparison-scenario"},
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, remoteReviewReq(t, tc.method, tc.path, `{}`))
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"github_review_local_only"`) {
			t.Fatalf("%s %s: expected 403 github_review_local_only, got %d %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// Authenticated remote caller can read snapshot and trigger scan.
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, remoteReviewReq(t, http.MethodGet, Route, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 remote snapshot, got %d %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, remoteReviewReq(t, http.MethodPost, Route+"/run", ""))
	if rec.Code != http.StatusOK || backend.runCalls != 1 {
		t.Fatalf("expected 200 POST /run with 1 call, got %d calls=%d body=%s", rec.Code, backend.runCalls, rec.Body.String())
	}
}

func TestWriteFailureMappings(t *testing.T) {
	cases := []struct {
		err    error
		status int
		code   string
	}{
		{reviewmodel.ErrConflict, http.StatusConflict, "github_review_conflict"},
		{reviewmodel.ErrReviewOutOfScope, http.StatusConflict, "github_review_out_of_scope"},
		{ghcli.ErrGitHubNotFound, http.StatusNotFound, "github_review_pr_not_found"},
		{reviewmodel.ErrInactive, http.StatusConflict, "github_review_inactive"},
		{reviewmodel.ErrRetryStale, http.StatusConflict, "github_review_retry_stale"},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		writeFailure(rec, tc.err)
		if rec.Code != tc.status || !strings.Contains(rec.Body.String(), `"`+tc.code+`"`) {
			t.Errorf("writeFailure(%v) = %d %s, want %d %s", tc.err, rec.Code, rec.Body.String(), tc.status, tc.code)
		}
	}
}
