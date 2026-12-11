package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/ghcli"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
)

const Route = "/api/github-review"

type Backend interface {
	Snapshot(context.Context) (reviewmodel.Snapshot, error)
	ReadSnapshot(context.Context, bool) (reviewmodel.Snapshot, error)
	InboxPage(context.Context, reviewmodel.InboxView, string) (reviewmodel.InboxPage, error)
	ExactReviewJob(context.Context, reviewmodel.Target) (reviewmodel.ReviewJobView, error)
	ReviewVMReadiness(context.Context, string) reviewmodel.ReviewVMReadiness
	Configure(context.Context, reviewmodel.Config) error
	ComparisonDetail(context.Context, string) (reviewmodel.CandidateComparison, error)
	RequestComparison(context.Context, reviewmodel.ComparisonRequest) error
	ApproveComparisonScenario(context.Context, reviewmodel.ApproveScenarioRequest) error
	FollowCandidate(context.Context, reviewmodel.CandidateDecision) error
	SaveCandidateCommentDraft(context.Context, reviewmodel.CandidateCommentDraftRequest, time.Time) error
	SetCandidateCommentDraftReviewed(context.Context, reviewmodel.CandidateCommentDraftRequest, bool, time.Time) error
	SaveCandidate(context.Context, reviewmodel.CandidateDecision) error
	RequestRun(context.Context) error
	ReviewSelected(context.Context, reviewmodel.ReviewPRRequest, *reviewmodel.RetryRequest) (reviewmodel.SelectedReview, error)
	ConfirmQuickTest(context.Context, reviewmodel.RetryRequest, string) error
	ReviewLatest(context.Context, reviewmodel.RetryRequest) (reviewmodel.SelectedReview, error)
	RetrySelectedTest(context.Context, reviewmodel.RetryRequest, int, string) error
	RefreshChecks(context.Context, reviewmodel.RetryRequest) error
	RequestRetry(context.Context, reviewmodel.RetryRequest) error
	Connect(context.Context, string) error
	Disconnect(context.Context, string) error
}

type Handler struct {
	service Backend
	routes  *http.ServeMux
}

func New(service Backend) *Handler {
	h := &Handler{service: service}
	h.routes = h.buildRoutes()
	return h
}

func (h *Handler) Register(mux *http.ServeMux) {
	register(mux, h.serve)
}

func RegisterUnavailable(mux *http.ServeMux, vmRegistryInvalid bool) {
	failure := reviewmodel.ErrStore
	if vmRegistryInvalid {
		failure = reviewmodel.ErrVMRegistryUnavailable
	}
	register(mux, func(w http.ResponseWriter, _ *http.Request) {
		writeFailure(w, failure)
	})
}

func localOnlyRoute(r *http.Request) bool {
	path := strings.TrimPrefix(r.URL.Path, Route)
	switch {
	case r.Method == http.MethodPut && path == "/config":
		return true
	case r.Method == http.MethodPost && (strings.HasPrefix(path, "/connect/") || strings.HasPrefix(path, "/disconnect/") || path == "/approve-comparison-scenario"):
		return true
	default:
		return false
	}
}

func register(mux *http.ServeMux, handler http.HandlerFunc) {
	guarded := func(w http.ResponseWriter, r *http.Request) {
		requireOrigin := r.Method != http.MethodGet
		if localOnlyRoute(r) {
			if !httpaccess.LocalRequest(r, requireOrigin) {
				writeResponse(w, http.StatusForbidden, map[string]string{
					"code": "github_review_local_only", "error": "Change GitHub Review settings and CLI connections on the computer running AXV.",
				})
				return
			}
		} else if !httpaccess.AllowRequest(r, requireOrigin) {
			writeResponse(w, http.StatusForbidden, map[string]string{
				"code": "github_review_local_only", "error": "Open GitHub Review on the computer running AXV.",
			})
			return
		}
		handler(w, r)
	}
	mux.HandleFunc(Route, guarded)
	mux.HandleFunc(Route+"/", guarded)
}

func (h *Handler) buildRoutes() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+Route, h.serveRoot)
	mux.HandleFunc("GET "+Route+"/inbox", h.serveInbox)
	mux.HandleFunc("GET "+Route+"/job", h.serveReviewJob)
	mux.HandleFunc("GET "+Route+"/vm-readiness", h.serveVMReadiness)
	mux.HandleFunc("GET "+Route+"/candidate-comparison/{id}", noQuery(h.serveComparisonDetail))
	mux.HandleFunc("PUT "+Route+"/config", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		config, err := parseConfig(w, r)
		if err != nil {
			return err
		}
		return h.service.Configure(r.Context(), config)
	}))
	mux.HandleFunc("POST "+Route+"/candidate-comparison", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		var q reviewmodel.ComparisonRequest
		err := readObject(w, r, 64<<10, map[string]any{
			"account": &q.Account, "repository": &q.Repository, "number": &q.Number,
			"baseSha": &q.BaseSHA, "headSha": &q.HeadSHA, "revision": &q.Revision, "candidateId": &q.CandidateID,
			"requestId": &q.RequestID, "runtimeId": &q.RuntimeID, "assertion": &q.Assertion,
		})
		if err != nil {
			return err
		}
		return h.service.RequestComparison(r.Context(), q)
	}))
	mux.HandleFunc("POST "+Route+"/approve-comparison-scenario", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		var req reviewmodel.ApproveScenarioRequest
		err := readObject(w, r, 4<<10, map[string]any{
			"account": &req.Account, "repository": &req.Repository, "number": &req.Number, "baseSha": &req.BaseSHA,
			"headSha": &req.HeadSHA, "revision": &req.Revision, "candidateId": &req.CandidateID,
			"comparisonId": &req.ComparisonID, "name": &req.Name, "enable": &req.Enable,
		})
		if err != nil {
			return err
		}
		return h.service.ApproveComparisonScenario(r.Context(), req)
	}))
	mux.HandleFunc("POST "+Route+"/candidate-followup", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		var req reviewmodel.CandidateDecision
		err := readObject(w, r, 2<<10, map[string]any{
			"account": &req.Account, "repository": &req.Repository, "number": &req.Number,
			"baseSha": &req.BaseSHA, "headSha": &req.HeadSHA, "previousCandidateId": &req.PreviousID,
		})
		if err != nil {
			return err
		}
		return h.service.FollowCandidate(r.Context(), req)
	}))
	mux.HandleFunc("POST "+Route+"/candidate-draft", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		var req reviewmodel.CandidateCommentDraftRequest
		err := readObject(w, r, 64<<10, map[string]any{
			"account": &req.Account, "repository": &req.Repository, "number": &req.Number,
			"baseSha": &req.BaseSHA, "headSha": &req.HeadSHA, "candidateId": &req.CandidateID,
			"revision": &req.Revision, "body": &req.Body,
		})
		if err != nil {
			return err
		}
		return h.service.SaveCandidateCommentDraft(r.Context(), req, time.Now())
	}))
	mux.HandleFunc("POST "+Route+"/candidate-draft-reviewed", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		var req reviewmodel.CandidateCommentDraftRequest
		var reviewed bool
		err := readObject(w, r, 2<<10, map[string]any{
			"account": &req.Account, "repository": &req.Repository, "number": &req.Number,
			"baseSha": &req.BaseSHA, "headSha": &req.HeadSHA, "candidateId": &req.CandidateID,
			"revision": &req.Revision, "reviewed": &reviewed,
		})
		if err != nil {
			return err
		}
		return h.service.SetCandidateCommentDraftReviewed(r.Context(), req, reviewed, time.Now())
	}))
	mux.HandleFunc("POST "+Route+"/candidate", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		var req reviewmodel.CandidateDecision
		err := readObject(w, r, 32<<10, map[string]any{
			"account": &req.Account, "repository": &req.Repository, "number": &req.Number,
			"baseSha": &req.BaseSHA, "headSha": &req.HeadSHA, "candidateId": &req.CandidateID,
			"revision": &req.Revision, "status": &req.Status, "note": &req.Note,
			"evidenceIds": &req.EvidenceIDs, "previousCandidateId": &req.PreviousID,
		})
		if err != nil {
			return err
		}
		return h.service.SaveCandidate(r.Context(), req)
	}))
	mux.HandleFunc("POST "+Route+"/run", h.snapshotAction(func(_ http.ResponseWriter, r *http.Request) error {
		return h.service.RequestRun(r.Context())
	}))
	mux.HandleFunc("POST "+Route+"/review-pr", noQuery(func(w http.ResponseWriter, r *http.Request) {
		var request reviewmodel.ReviewPRRequest
		err := readObject(w, r, 2<<10, map[string]any{
			"repository": &request.Repository, "number": &request.Number, "revision": &request.Revision,
		})
		if err != nil {
			writeFailure(w, err)
			return
		}
		selected, err := h.service.ReviewSelected(r.Context(), request, nil)
		h.finishSnapshot(w, r, err, &selected)
	}))
	mux.HandleFunc("POST "+Route+"/confirm-test-recommendation", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		var request reviewmodel.RetryRequest
		var recommendationID string
		err := readObject(w, r, 2<<10, map[string]any{
			"repository": &request.Repository, "number": &request.Number, "baseSha": &request.BaseSHA,
			"headSha": &request.HeadSHA, "revision": &request.Revision, "recommendationId": &recommendationID,
		})
		if err != nil {
			return err
		}
		return h.service.ConfirmQuickTest(r.Context(), request, recommendationID)
	}))
	mux.HandleFunc("POST "+Route+"/review-latest", noQuery(func(w http.ResponseWriter, r *http.Request) {
		request, err := readRetryRequest(w, r)
		if err != nil {
			writeFailure(w, err)
			return
		}
		selected, err := h.service.ReviewLatest(r.Context(), request)
		h.finishSnapshot(w, r, err, &selected)
	}))
	mux.HandleFunc("POST "+Route+"/retry", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		request, err := readRetryRequest(w, r)
		if err != nil {
			return err
		}
		return h.service.RequestRetry(r.Context(), request)
	}))
	mux.HandleFunc("POST "+Route+"/refresh-checks", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		request, err := readRetryRequest(w, r)
		if err != nil {
			return err
		}
		return h.service.RefreshChecks(r.Context(), request)
	}))
	mux.HandleFunc("POST "+Route+"/retry-test", h.snapshotAction(func(w http.ResponseWriter, r *http.Request) error {
		var request reviewmodel.RetryRequest
		var attempt int
		var testID string
		err := readObject(w, r, 2<<10, map[string]any{
			"repository": &request.Repository, "number": &request.Number, "baseSha": &request.BaseSHA,
			"headSha": &request.HeadSHA, "revision": &request.Revision, "attempt": &attempt, "testId": &testID,
		}, "testId")
		if err != nil {
			return err
		}
		return h.service.RetrySelectedTest(r.Context(), request, attempt, testID)
	}))
	for _, provider := range []string{"github", "codex"} {
		mux.HandleFunc("POST "+Route+"/connect/"+provider, noQuery(func(w http.ResponseWriter, r *http.Request) {
			err := h.service.Connect(r.Context(), provider)
			var login *reviewmodel.ConnectionError
			if errors.As(err, &login) {
				writeResponse(w, http.StatusServiceUnavailable, map[string]string{
					"code": "github_review_connection_failed", "error": login.Error(),
				})
				return
			}
			h.finishSnapshot(w, r, err, nil)
		}))
		mux.HandleFunc("POST "+Route+"/disconnect/"+provider, h.snapshotAction(func(_ http.ResponseWriter, r *http.Request) error {
			return h.service.Disconnect(r.Context(), provider)
		}))
	}
	return mux
}

func (h *Handler) serve(w http.ResponseWriter, r *http.Request) {
	if _, pattern := h.routes.Handler(r); pattern == "" {
		if r.URL.RawQuery != "" {
			writeFailure(w, reviewmodel.ErrInvalid)
			return
		}
		writeResponse(w, http.StatusNotFound, map[string]string{
			"code": "not_found", "error": "Unknown GitHub Review operation.",
		})
		return
	}
	h.routes.ServeHTTP(w, r)
}

func noQuery(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RawQuery != "" {
			writeFailure(w, reviewmodel.ErrInvalid)
			return
		}
		next(w, r)
	}
}

func (h *Handler) snapshotAction(run func(http.ResponseWriter, *http.Request) error) http.HandlerFunc {
	return noQuery(func(w http.ResponseWriter, r *http.Request) {
		h.finishSnapshot(w, r, run(w, r), nil)
	})
}

func (h *Handler) finishSnapshot(w http.ResponseWriter, r *http.Request, err error, selected *reviewmodel.SelectedReview) {
	if err != nil {
		writeFailure(w, err)
		return
	}
	view, err := h.service.Snapshot(r.Context())
	if err != nil {
		writeFailure(w, reviewmodel.ErrStore)
		return
	}
	view.CanConfigure = httpaccess.LocalRequest(r, false)
	if selected != nil {
		writeResponse(w, http.StatusOK, struct {
			reviewmodel.Snapshot
			SelectedReview reviewmodel.SelectedReview `json:"selectedReview"`
		}{view, *selected})
		return
	}
	writeResponse(w, http.StatusOK, view)
}

func (h *Handler) serveRoot(w http.ResponseWriter, r *http.Request) {
	if r.URL.RawQuery == "summary=1" {
		view, err := h.service.ReadSnapshot(r.Context(), true)
		view.CanConfigure = httpaccess.LocalRequest(r, false)
		writeReviewRead(w, view, err)
		return
	}
	if r.URL.RawQuery != "" {
		writeFailure(w, reviewmodel.ErrInvalid)
		return
	}
	h.finishSnapshot(w, r, nil, nil)
}

func (h *Handler) serveVMReadiness(w http.ResponseWriter, r *http.Request) {
	query, err := allowedQuery(r.URL.RawQuery, "repository")
	repository := query.Get("repository")
	if err != nil || !reviewmodel.ValidRepository(repository) {
		writeFailure(w, reviewmodel.ErrInvalid)
		return
	}
	writeResponse(w, http.StatusOK, h.service.ReviewVMReadiness(r.Context(), repository))
}

func (h *Handler) serveComparisonDetail(w http.ResponseWriter, r *http.Request) {
	run, err := h.service.ComparisonDetail(r.Context(), r.PathValue("id"))
	writeReviewRead(w, run, err)
}

func readRetryRequest(w http.ResponseWriter, r *http.Request) (reviewmodel.RetryRequest, error) {
	var request reviewmodel.RetryRequest
	err := readObject(w, r, 2<<10, map[string]any{
		"repository": &request.Repository, "number": &request.Number,
		"baseSha": &request.BaseSHA, "headSha": &request.HeadSHA, "revision": &request.Revision,
	})
	return request, err
}

func allowedQuery(raw string, keys ...string) (url.Values, error) {
	query, err := url.ParseQuery(raw)
	if err != nil {
		return nil, reviewmodel.ErrInvalid
	}
	for key, values := range query {
		if len(values) != 1 {
			return nil, reviewmodel.ErrInvalid
		}
		found := false
		for _, option := range keys {
			if key == option {
				found = true
				break
			}
		}
		if !found {
			return nil, reviewmodel.ErrInvalid
		}
	}
	return query, nil
}

func (h *Handler) serveInbox(w http.ResponseWriter, r *http.Request) {
	query, err := allowedQuery(r.URL.RawQuery, "view", "cursor")
	view := reviewmodel.InboxView(query.Get("view"))
	if err != nil || !view.Valid() {
		writeFailure(w, reviewmodel.ErrInvalid)
		return
	}
	page, err := h.service.InboxPage(r.Context(), view, query.Get("cursor"))
	writeReviewRead(w, page, err)
}

func (h *Handler) serveReviewJob(w http.ResponseWriter, r *http.Request) {
	query, err := allowedQuery(r.URL.RawQuery, "repository", "number", "baseSha", "headSha")
	number, numberErr := strconv.Atoi(query.Get("number"))
	target := reviewmodel.Target{Repository: query.Get("repository"), Number: number, BaseSHA: query.Get("baseSha"), HeadSHA: query.Get("headSha")}
	if err != nil || numberErr != nil || strconv.Itoa(number) != query.Get("number") || !target.Valid() {
		writeFailure(w, reviewmodel.ErrInvalid)
		return
	}
	view, err := h.service.ExactReviewJob(r.Context(), target)
	writeReviewRead(w, view, err)
}

func writeReviewRead(w http.ResponseWriter, value any, err error) {
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeResponse(w, http.StatusOK, value)
}

func parseConfig(w http.ResponseWriter, r *http.Request) (reviewmodel.Config, error) {
	var config reviewmodel.Config
	err := readObject(w, r, 2<<20, map[string]any{
		"repositories": &config.Repositories, "intervalMinutes": &config.IntervalMinutes,
		"enabled": &config.Enabled, "publishRepositories": &config.PublishRepositories,
		"repositoryPolicies": &config.RepositoryPolicies, "repositoryVmTargets": &config.RepositoryVMTargets,
		"dailyLimit": &config.DailyLimit, "revision": &config.Revision,
		"watchOnly": &config.WatchOnly,
	}, "watchOnly", "repositoryVmTargets")
	if err != nil || config.Revision == 0 || len(config.PublishRepositories) > 0 {
		return reviewmodel.Config{}, reviewmodel.ErrInvalid
	}
	return config.Normalized()
}

func readObject(w http.ResponseWriter, r *http.Request, maxBytes int64, fields map[string]any, optional ...string) error {
	data, err := httpx.ReadJSONBody(w, r, httpx.DecodeOptions{
		MaxBytes:           maxBytes,
		RequireContentType: true,
		RequireUnicode:     true,
		RequireObject:      true,
	})
	if err != nil {
		return reviewmodel.ErrInvalid
	}
	return reviewmodel.DecodeFields(data, fields, optional...)
}

func githubConnectionError(err error) bool {
	return errors.Is(err, ghcli.ErrGitHubRateLimited) || errors.Is(err, ghcli.ErrGitHubAccountChange) || errors.Is(err, ghcli.ErrGitHubLoginRequired)
}

func writeFailure(w http.ResponseWriter, err error) {
	status, code, message := http.StatusServiceUnavailable, "github_review_unavailable", reviewmodel.ErrStore.Error()
	switch {
	case errors.Is(err, reviewmodel.ErrReviewJobNotFound):
		status, code, message = http.StatusNotFound, "github_review_job_not_found", reviewmodel.ErrReviewJobNotFound.Error()
	case errors.Is(err, reviewmodel.ErrComparisonNotFound):
		status, code, message = http.StatusNotFound, "github_review_comparison_not_found", reviewmodel.ErrComparisonNotFound.Error()
	case errors.Is(err, reviewmodel.ErrComparisonBusy), errors.Is(err, reviewmodel.ErrComparisonVM):
		status, code, message = http.StatusConflict, "github_review_comparison_unavailable", err.Error()
	case errors.Is(err, reviewmodel.ErrScenarioApproval):
		status, code, message = http.StatusConflict, "github_review_scenario_approval", err.Error()
	case errors.Is(err, reviewmodel.ErrCandidateConflict):
		status, code, message = http.StatusConflict, "github_review_candidate_conflict", reviewmodel.ErrCandidateConflict.Error()
	case errors.Is(err, reviewmodel.ErrCandidateDraftConflict):
		status, code, message = http.StatusConflict, "github_review_draft_conflict", reviewmodel.ErrCandidateDraftConflict.Error()
	case errors.Is(err, reviewmodel.ErrInvalid):
		status, code, message = http.StatusBadRequest, "github_review_invalid", "Provide valid GitHub Review settings or an exact pull request revision."
	case errors.Is(err, reviewmodel.ErrConflict):
		status, code, message = http.StatusConflict, "github_review_conflict", "GitHub Review settings changed. Reload them before saving."
	case errors.Is(err, reviewmodel.ErrReviewDisconnected):
		status, code, message = http.StatusConflict, "github_review_disconnected", reviewmodel.ErrReviewDisconnected.Error()
	case errors.Is(err, reviewmodel.ErrReviewOutOfScope):
		status, code, message = http.StatusConflict, "github_review_out_of_scope", reviewmodel.ErrReviewOutOfScope.Error()
	case errors.Is(err, reviewmodel.ErrReviewNotReady):
		status, code, message = http.StatusConflict, "github_review_not_ready", reviewmodel.ErrReviewNotReady.Error()
	case errors.Is(err, ghcli.ErrGitHubNotFound):
		status, code, message = http.StatusNotFound, "github_review_pr_not_found", "GitHub could not find that pull request for the connected account."
	case errors.Is(err, reviewmodel.ErrReviewLookup):
		status, code, message = http.StatusServiceUnavailable, "github_review_pr_lookup_failed", reviewmodel.ErrReviewLookup.Error()
	case errors.Is(err, reviewmodel.ErrVMRegistryUnavailable):
		status, code, message = http.StatusServiceUnavailable, "github_review_vm_registry_invalid", reviewmodel.ErrVMRegistryUnavailable.Error()
	case errors.Is(err, reviewmodel.ErrInactive):
		status, code, message = http.StatusConflict, "github_review_inactive", "Connect GitHub and Codex and enable polling first."
	case errors.Is(err, reviewmodel.ErrRetryStale):
		status, code, message = http.StatusConflict, "github_review_retry_stale", "The selected review or pull request changed. Refresh History before retrying."
	case githubConnectionError(err):
		status, code, message = http.StatusServiceUnavailable, "github_review_connection_failed", err.Error()
	}
	writeResponse(w, status, map[string]string{"code": code, "error": message})
}

func writeResponse(w http.ResponseWriter, status int, value any) {
	httpx.WriteJSON(w, status, value)
}
