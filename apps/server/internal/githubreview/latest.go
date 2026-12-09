package githubreview

import (
	"context"
	"errors"
	"strings"
	"time"

	reviewstore "github.com/cofy-x/axv/apps/server/internal/githubreview/internal/store"
)

// ReviewLatest resolves the displayed PR against the enrolled GitHub account.
func (s *Service) ReviewLatest(ctx context.Context, request RetryRequest) (selectedReview, error) {
	if !request.Valid() {
		return selectedReview{}, ErrInvalid
	}
	return s.ReviewSelected(ctx, reviewPRRequest{Repository: request.Repository, Number: request.Number, Revision: request.Revision}, &request)
}

func (s *Service) ReviewSelected(ctx context.Context, request reviewPRRequest, displayed *RetryRequest) (selectedReview, error) {
	if !request.Valid() {
		return selectedReview{}, ErrInvalid
	}
	s.scheduler.selectionMu.Lock()
	defer s.scheduler.selectionMu.Unlock()
	settings, err := s.store.Settings(ctx)
	if err != nil {
		return selectedReview{}, errStore
	}
	if settings.Revision != request.Revision {
		return selectedReview{}, ErrConflict
	}
	if !settings.Connected() {
		return selectedReview{}, errReviewDisconnected
	}
	selected := Target{Repository: request.Repository, Number: request.Number}
	if displayed != nil {
		job, err := reviewstore.DisplayedReview(ctx, s.store.DB(), settings.Account, *displayed)
		if err != nil {
			return selectedReview{}, err
		}
		selected = job.Target
	}
	remote, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	current, err := s.github.Current(remote, selected, settings.Account)
	if err != nil {
		if displayed == nil && !githubConnectionError(err) && !errors.Is(err, ErrGitHubNotFound) {
			return selectedReview{}, errReviewLookup
		}
		return selectedReview{}, err
	}
	if !current.Valid() || !strings.EqualFold(current.Repository, selected.Repository) || current.Number != selected.Number {
		if displayed == nil {
			return selectedReview{}, errReviewLookup
		}
		return selectedReview{}, ErrRetryStale
	}
	if displayed == nil {
		if !settings.Watches(current.Repository) && !current.Requested {
			return selectedReview{}, errReviewOutOfScope
		}
		if current.Closed || current.Draft {
			return selectedReview{}, errReviewNotReady
		}
	}
	s.scheduler.markSelectedLocked(current)
	now := time.Now()
	if err := s.observeComparison(remote, settings.Account, current, now); err != nil {
		return selectedReview{}, err
	}
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if err := s.store.EnqueueSelected(ctx, settings.Account, request.Revision, displayed, current, now); err != nil {
		return selectedReview{}, err
	}
	job, err := s.store.Job(ctx, settings.Account, current.Repository, current.Number, current.HeadSHA)
	s.wakeReviews()
	if err != nil {
		return selectedReview{}, errStore
	}
	return selectedReview{
		Repository: job.Repository, Number: job.Number, BaseSHA: job.BaseSHA, HeadSHA: job.HeadSHA, Status: job.Status,
	}, nil
}
