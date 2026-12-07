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
}

func New(service Backend) *Handler {
	return &Handler{service: service}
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

func (h *Handler) serve(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, Route)
	if r.Method == http.MethodGet {
		switch path {
		case "":
			if r.URL.RawQuery == "summary=1" {
				view, err := h.service.ReadSnapshot(r.Context(), true)
				view.CanConfigure = httpaccess.LocalRequest(r, false)
				writeReviewRead(w, view, err)
				return
			}
		case "/inbox":
			h.serveInbox(w, r)
			return
		case "/job":
			h.serveReviewJob(w, r)
			return
		case "/vm-readiness":
			query, err := allowedQuery(r.URL.RawQuery, "repository")
			repository := query.Get("repository")
			if err != nil || !reviewmodel.ValidRepository(repository) {
				writeFailure(w, reviewmodel.ErrInvalid)
				return
			}
			writeResponse(w, http.StatusOK, h.service.ReviewVMReadiness(r.Context(), repository))
			return
		}
	}
	if r.URL.RawQuery != "" {
		writeFailure(w, reviewmodel.ErrInvalid)
		return
	}
	ctx := r.Context()
	var err error
	var selected reviewmodel.SelectedReview
	switch {
	case r.Method == http.MethodGet && path == "":
	case r.Method == http.MethodPut && path == "/config":
		var config reviewmodel.Config
		config, err = parseConfig(w, r)
		if err == nil {
			err = h.service.Configure(ctx, config)
		}
	case r.Method == http.MethodGet && strings.HasPrefix(path, "/candidate-comparison/"):
		var run reviewmodel.CandidateComparison
		run, err = h.service.ComparisonDetail(ctx, strings.TrimPrefix(path, "/candidate-comparison/"))
		if err == nil {
			writeResponse(w, http.StatusOK, run)
			return
		}
	case r.Method == http.MethodPost && path == "/candidate-comparison":
		var q reviewmodel.ComparisonRequest
		err = readObject(w, r, 64<<10, map[string]any{"account": &q.Account, "repository": &q.Repository, "number": &q.Number,
			"baseSha": &q.BaseSHA, "headSha": &q.HeadSHA, "revision": &q.Revision, "candidateId": &q.CandidateID,
			"requestId": &q.RequestID, "runtimeId": &q.RuntimeID, "assertion": &q.Assertion})
		if err == nil {
			err = h.service.RequestComparison(ctx, q)
		}
	case r.Method == http.MethodPost && path == "/approve-comparison-scenario":
		var req reviewmodel.ApproveScenarioRequest
		err = readObject(w, r, 4<<10, map[string]any{
			"account": &req.Account, "repository": &req.Repository, "number": &req.Number, "baseSha": &req.BaseSHA,
			"headSha": &req.HeadSHA, "revision": &req.Revision, "candidateId": &req.CandidateID,
			"comparisonId": &req.ComparisonID, "name": &req.Name, "enable": &req.Enable,
		})
		if err == nil {
			err = h.service.ApproveComparisonScenario(ctx, req)
		}
	case r.Method == http.MethodPost && path == "/candidate-followup":
		var req reviewmodel.CandidateDecision
		err = readObject(w, r, 2<<10, map[string]any{"account": &req.Account, "repository": &req.Repository, "number": &req.Number, "baseSha": &req.BaseSHA, "headSha": &req.HeadSHA, "previousCandidateId": &req.PreviousID})
		if err == nil {
			err = h.service.FollowCandidate(ctx, req)
		}
	case r.Method == http.MethodPost && path == "/candidate-draft":
		var req reviewmodel.CandidateCommentDraftRequest
		err = readObject(w, r, 64<<10, map[string]any{"account": &req.Account, "repository": &req.Repository, "number": &req.Number,
			"baseSha": &req.BaseSHA, "headSha": &req.HeadSHA, "candidateId": &req.CandidateID, "revision": &req.Revision, "body": &req.Body})
		if err == nil {
			err = h.service.SaveCandidateCommentDraft(ctx, req, time.Now())
		}
	case r.Method == http.MethodPost && path == "/candidate-draft-reviewed":
		var req reviewmodel.CandidateCommentDraftRequest
		var reviewed bool
		err = readObject(w, r, 2<<10, map[string]any{"account": &req.Account, "repository": &req.Repository, "number": &req.Number,
			"baseSha": &req.BaseSHA, "headSha": &req.HeadSHA, "candidateId": &req.CandidateID, "revision": &req.Revision, "reviewed": &reviewed})
		if err == nil {
			err = h.service.SetCandidateCommentDraftReviewed(ctx, req, reviewed, time.Now())
		}
	case r.Method == http.MethodPost && path == "/candidate":
		var req reviewmodel.CandidateDecision
		err = readObject(w, r, 32<<10, map[string]any{"account": &req.Account, "repository": &req.Repository, "number": &req.Number,
			"baseSha": &req.BaseSHA, "headSha": &req.HeadSHA, "candidateId": &req.CandidateID, "revision": &req.Revision, "status": &req.Status,
			"note": &req.Note, "evidenceIds": &req.EvidenceIDs, "previousCandidateId": &req.PreviousID})
		if err == nil {
			err = h.service.SaveCandidate(ctx, req)
		}
	case r.Method == http.MethodPost && path == "/run":
		err = h.service.RequestRun(ctx)
	case r.Method == http.MethodPost && path == "/review-pr":
		var request reviewmodel.ReviewPRRequest
		err = readObject(w, r, 2<<10, map[string]any{
			"repository": &request.Repository, "number": &request.Number, "revision": &request.Revision,
		})
		if err == nil {
			selected, err = h.service.ReviewSelected(ctx, request, nil)
		}
	case r.Method == http.MethodPost && path == "/confirm-test-recommendation":
		var request reviewmodel.RetryRequest
		var recommendationID string
		err = readObject(w, r, 2<<10, map[string]any{
			"repository": &request.Repository, "number": &request.Number, "baseSha": &request.BaseSHA,
			"headSha": &request.HeadSHA, "revision": &request.Revision, "recommendationId": &recommendationID,
		})
		if err == nil {
			err = h.service.ConfirmQuickTest(ctx, request, recommendationID)
		}
	case r.Method == http.MethodPost && (path == "/review-latest" || path == "/retry" || path == "/retry-test" || path == "/refresh-checks"):
		var request reviewmodel.RetryRequest
		var attempt int
		var testID string
		var optional []string
		fields := map[string]any{
			"repository": &request.Repository, "number": &request.Number, "baseSha": &request.BaseSHA,
			"headSha": &request.HeadSHA, "revision": &request.Revision,
		}
		if path == "/retry-test" {
			fields["attempt"] = &attempt
			fields["testId"] = &testID
			optional = []string{"testId"}
		}
		err = readObject(w, r, 2<<10, fields, optional...)
		if err == nil && path == "/review-latest" {
			selected, err = h.service.ReviewLatest(ctx, request)
		} else if err == nil && path == "/retry-test" {
			err = h.service.RetrySelectedTest(ctx, request, attempt, testID)
		} else if err == nil && path == "/refresh-checks" {
			err = h.service.RefreshChecks(ctx, request)
		} else if err == nil {
			err = h.service.RequestRetry(ctx, request)
		}
	case r.Method == http.MethodPost && (path == "/connect/github" || path == "/connect/codex"):
		err = h.service.Connect(ctx, strings.TrimPrefix(path, "/connect/"))
		var login *reviewmodel.ConnectionError
		if errors.As(err, &login) {
			writeResponse(w, http.StatusServiceUnavailable, map[string]string{"code": "github_review_connection_failed", "error": login.Error()})
			return
		}
	case r.Method == http.MethodPost && (path == "/disconnect/github" || path == "/disconnect/codex"):
		err = h.service.Disconnect(ctx, strings.TrimPrefix(path, "/disconnect/"))
	default:
		writeResponse(w, http.StatusNotFound, map[string]string{"code": "not_found", "error": "Unknown GitHub Review operation."})
		return
	}
	if err != nil {
		writeFailure(w, err)
		return
	}
	view, err := h.service.Snapshot(ctx)
	if err != nil {
		writeFailure(w, reviewmodel.ErrStore)
		return
	}
	view.CanConfigure = httpaccess.LocalRequest(r, false)
	if path == "/review-pr" || path == "/review-latest" {
		writeResponse(w, http.StatusOK, struct {
			reviewmodel.Snapshot
			SelectedReview reviewmodel.SelectedReview `json:"selectedReview"`
		}{view, selected})
		return
	}
	writeResponse(w, http.StatusOK, view)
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
