package githubreview

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/owneddir"
)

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

// Provider adapters report only sanitized connection failures.
type connectionError struct{ error }

type discoveryObservation struct {
	startedAt time.Time
	successAt time.Time
	requested bool
	scanning  bool
	error     string
}

type Service struct {
	vm        VMTestRunner
	store     *store
	github    githubProvider
	auth      authProvider
	runner    reviewer
	ctx       context.Context
	cancel    context.CancelFunc
	wake      chan struct{}
	retryWake chan struct{}
	done      chan struct{}

	authMu    sync.Mutex
	enrolling map[string]bool
	observed  map[string]observedConnection

	policyMu        sync.Mutex
	deferredOutcome *Job // owned by the worker loop

	vmTargetsMu sync.RWMutex
	vmTargets   map[string]ReviewVMTarget

	discoveryMu        sync.Mutex
	selectedDuringScan map[string]bool
	pollMu             sync.Mutex
	discovery          discoveryObservation
	pollAt             time.Time
	pollError          string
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
	if initial, err := storage.settings(parent); err == nil {
		s.setSavedVMTargets(initial.RepositoryVMTargets)
	}
	go s.run()
	return s, nil
}

func newService(ctx context.Context, cancel context.CancelFunc, store *store, github githubProvider, auth authProvider, runner reviewer) *Service {
	return &Service{
		store: store, github: github, auth: auth, runner: runner, ctx: ctx, cancel: cancel,
		wake: make(chan struct{}, 1), retryWake: make(chan struct{}, 1), done: make(chan struct{}),
		enrolling: make(map[string]bool), observed: make(map[string]observedConnection),
	}
}

func (s *Service) Close() error {
	s.cancel()
	<-s.done
	s.auth.Stop("github")
	s.auth.Stop("codex")
	return s.store.db.Close()
}

func (s *Service) schedule() {
	s.pollMu.Lock()
	s.discovery.requested = true
	s.pollMu.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Service) requestRun(ctx context.Context) error {
	current, err := s.store.settings(ctx)
	if err != nil {
		return err
	}
	if !current.active() {
		return ErrInactive
	}
	s.schedule()
	return nil
}

func (s *Service) requestRetry(ctx context.Context, request RetryRequest) error {
	if !request.valid() {
		return ErrInvalid
	}
	saved, err := s.store.settings(ctx)
	if err != nil {
		return errStore
	}
	if saved.Revision != request.Revision {
		return ErrConflict
	}
	if !saved.active() {
		return ErrInactive
	}
	job, err := s.store.job(ctx, saved.account, request.Repository, request.Number, request.HeadSHA)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrRetryStale
	}
	if err != nil {
		return errStore
	}
	if job.BaseSHA != request.BaseSHA || !job.canRetryReview() {
		return ErrRetryStale
	}
	check, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	current, err := s.github.Current(check, job.Target, saved.account)
	if err != nil {
		return err
	}
	s.policyMu.Lock()
	err = s.store.retry(ctx, saved.account, request, current, time.Now())
	s.policyMu.Unlock()
	if err != nil {
		return err
	}
	select {
	case s.retryWake <- struct{}{}:
	default:
	}
	return nil
}

func (s *Service) connect(ctx context.Context, provider string) error {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	if err := s.auth.Connect(ctx, provider); err != nil {
		return &connectionError{err}
	}
	s.enrolling[provider] = true
	delete(s.observed, provider)
	_, err := s.observeLocked(ctx, provider)
	return err
}

func (s *Service) disconnect(ctx context.Context, provider string) error {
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
	return s.store.attach(ctx, provider, identity)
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

func (s *Service) configure(ctx context.Context, config Config) error {
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.store.configure(ctx, config); err != nil {
		return err
	}
	s.setSavedVMTargets(config.RepositoryVMTargets)
	s.schedule()
	return nil
}
