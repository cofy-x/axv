package githubreview

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	reviewstore "github.com/cofy-x/axv/apps/server/internal/githubreview/internal/store"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/vmtest"
	notificationevent "github.com/cofy-x/axv/apps/server/internal/notifications/event"
	"github.com/cofy-x/axv/apps/server/internal/platform/owneddir"
)

//go:embed migrations/*.sql
var migrations embed.FS

func openStore(ctx context.Context, filename string) (*store, error) {
	return reviewstore.Open(ctx, filename, migrations)
}

type githubProvider interface {
	Discover(context.Context, []string, string, bool) ([]Target, error)
	Checks(context.Context, Target, string, Checks) (Checks, error)
	Current(context.Context, Target, string) (Target, error)
	Token(context.Context, string) (string, error)
}

type authProvider interface {
	Inspect(context.Context, string) Connection
	Connect(context.Context, string) error
	Stop(string)
}

type reviewer interface {
	Review(context.Context, Target, string, string, func(string) error) ([]Finding, error)
}

type Options struct {
	VMTests   VMTestRunner
	Directory string
	ProxyURL  string
}

type observedConnection struct {
	value Connection
	at    time.Time
}

type Service struct {
	vm        VMTestRunner
	store     *store
	github    githubProvider
	auth      authProvider
	runner    reviewer
	ctx       context.Context
	cancel    context.CancelFunc
	scheduler discoveryScheduler
	retryWake chan struct{}
	done      chan struct{}

	authMu    sync.Mutex
	enrolling map[string]bool
	observed  map[string]observedConnection

	policyMu        sync.Mutex
	deferredOutcome *Job // owned by the worker loop

	vmTargetsMu sync.RWMutex
	vmTargets   map[string]ReviewVMTarget
}

func Open(parent context.Context, options Options) (*Service, error) {
	if err := owneddir.Ensure(options.Directory, "axv-github-review"); err != nil {
		return nil, err
	}
	storage, err := openStore(parent, filepath.Join(options.Directory, "reviews.sqlite"))
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(parent)
	github := GitHubCLI{Directory: options.Directory}
	auth := &Auth{Context: ctx, GitHub: github, ProxyURL: options.ProxyURL, WorkDir: options.Directory}
	runner := CodexRunner{WorkDir: options.Directory, ProxyURL: options.ProxyURL}
	s := newService(ctx, cancel, storage, github, auth, runner)
	s.vm = options.VMTests
	if initial, err := storage.Settings(parent); err == nil {
		s.setSavedVMTargets(initial.RepositoryVMTargets)
	}
	go s.run()
	return s, nil
}

func newService(ctx context.Context, cancel context.CancelFunc, store *store, github githubProvider, auth authProvider, runner reviewer) *Service {
	return &Service{
		store: store, github: github, auth: auth, runner: runner, ctx: ctx, cancel: cancel,
		scheduler: discoveryScheduler{wake: make(chan struct{}, 1)}, retryWake: make(chan struct{}, 1), done: make(chan struct{}),
		enrolling: make(map[string]bool), observed: make(map[string]observedConnection),
	}
}

func (s *Service) Close() error {
	s.cancel()
	<-s.done
	s.auth.Stop("github")
	s.auth.Stop("codex")
	return s.store.Close()
}

func (s *Service) RequestRun(ctx context.Context) error {
	current, err := s.store.Settings(ctx)
	if err != nil {
		return err
	}
	if !current.Active() {
		return ErrInactive
	}
	s.scheduler.request()
	return nil
}

func (s *Service) RequestRetry(ctx context.Context, request RetryRequest) error {
	if !request.Valid() {
		return ErrInvalid
	}
	saved, err := s.store.Settings(ctx)
	if err != nil {
		return errStore
	}
	if saved.Revision != request.Revision {
		return ErrConflict
	}
	if !saved.Active() {
		return ErrInactive
	}
	job, err := s.store.Job(ctx, saved.Account, request.Repository, request.Number, request.HeadSHA)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrRetryStale
	}
	if err != nil {
		return errStore
	}
	if job.BaseSHA != request.BaseSHA || !job.CanRetryReview() {
		return ErrRetryStale
	}
	check, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	current, err := s.github.Current(check, job.Target, saved.Account)
	if err != nil {
		return err
	}
	s.policyMu.Lock()
	err = s.store.Retry(ctx, saved.Account, request, current, time.Now())
	s.policyMu.Unlock()
	if err != nil {
		return err
	}
	s.wakeReviews()
	return nil
}

func (s *Service) Connect(ctx context.Context, provider string) error {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	if err := s.auth.Connect(ctx, provider); err != nil {
		return &connectionError{Err: err}
	}
	s.enrolling[provider] = true
	delete(s.observed, provider)
	_, err := s.observeLocked(ctx, provider)
	return err
}

func (s *Service) Disconnect(ctx context.Context, provider string) error {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	if err := s.attach(ctx, provider, ""); err != nil {
		return err
	}
	delete(s.enrolling, provider)
	delete(s.observed, provider)
	s.auth.Stop(provider)
	return nil
}

func (s *Service) attach(ctx context.Context, provider, identity string) error {
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	return s.store.Attach(ctx, provider, identity)
}

func (s *Service) setSavedVMTargets(targets map[string]ReviewVMTarget) {
	normalized := make(map[string]ReviewVMTarget, len(targets))
	for repo, target := range targets {
		normalized[strings.ToLower(repo)] = target
	}
	s.vmTargetsMu.Lock()
	s.vmTargets = normalized
	s.vmTargetsMu.Unlock()
}

func (s *Service) savedVMTargets() map[string]ReviewVMTarget {
	s.vmTargetsMu.RLock()
	defer s.vmTargetsMu.RUnlock()
	if len(s.vmTargets) == 0 {
		return nil
	}
	copyMap := make(map[string]ReviewVMTarget, len(s.vmTargets))
	for key, target := range s.vmTargets {
		copyMap[key] = target
	}
	return copyMap
}

func (s *Service) Configure(ctx context.Context, config Config) error {
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.store.Configure(ctx, config); err != nil {
		return err
	}
	s.setSavedVMTargets(config.RepositoryVMTargets)
	s.scheduler.request()
	return nil
}

func (s *Service) InboxPage(ctx context.Context, view inboxView, cursor string) (InboxPage, error) {
	return s.store.InboxPage(ctx, view, cursor, s.scenarioVMReady)
}

func (s *Service) ReviewVMReadiness(ctx context.Context, repository string) ReviewVMReadiness {
	return vmtest.CheckReadiness(ctx, s.vmForRepository(repository))
}

func (s *Service) FollowCandidate(ctx context.Context, r candidateDecision) error {
	return s.store.FollowCandidate(ctx, r)
}

func (s *Service) SaveCandidateCommentDraft(ctx context.Context, r candidateCommentDraftRequest, now time.Time) error {
	return s.store.SaveCandidateCommentDraft(ctx, r, now)
}

func (s *Service) SetCandidateCommentDraftReviewed(ctx context.Context, r candidateCommentDraftRequest, reviewed bool, now time.Time) error {
	return s.store.SetCandidateCommentDraftReviewed(ctx, r, reviewed, now)
}

func (s *Service) SaveCandidate(ctx context.Context, r candidateDecision) error {
	return s.store.SaveCandidate(ctx, r)
}

func (s *Service) vmForRepository(repository string) VMTestRunner {
	if v, ok := s.vm.(ComputeVMTests); ok {
		scoped, _ := v.ForRepositoryWithSettings(repository, s.savedVMTargets())
		return scoped
	}
	return s.vm
}

func (s *Service) comparisonReady() bool {
	return reviewVMConfigured(s.vm)
}

func (s *Service) scenarioVMReady(repository string) bool {
	vm := s.vmForRepository(repository)
	_, ok := vm.(scenarioBindingProvider)
	return ok && reviewVMConfigured(vm)
}

func (s *Service) repositoryEnvironments(repositories []string) map[string]ReviewVMEnvironment {
	return vmtest.RepositoryEnvironments(s.vm, repositories, s.savedVMTargets())
}

// NotificationSources exposes content-free GitHub Review finding observations
// for the shared workstation notification intake.
func (s *Service) NotificationSources(ctx context.Context, cursors map[string]uint64) ([]notificationevent.Batch, error) {
	if s == nil {
		return nil, nil
	}
	return s.store.NotificationSources(ctx, cursors)
}

// ResolveNotification checks whether the recorded GitHub Review finding event
// still exists and whether that exact review revision remains current.
func (s *Service) ResolveNotification(ctx context.Context, target notificationevent.Target) (notificationevent.Resolution, error) {
	if s == nil {
		return notificationevent.Resolution{Target: target}, nil
	}
	return s.store.ResolveNotification(ctx, target)
}

// Keep unused-import sentinel clean when reviewmodel only comes through aliases.
var _ = reviewmodel.SourceRepository
