package githubreview

import (
	"context"
	"strings"
)

func (s *store) reviewScenarioOffers(ctx context.Context, started Job) ([]reviewScenarioOffer, error) {
	if started.Evidence == nil || !started.Evidence.Policy.AutoCandidateValidation {
		return nil, nil
	}
	policy := started.Evidence.Policy
	byRepo, err := queryApprovedComparisonScenarios(ctx, s.db, approvedScenariosSelect+" AND s.repository=? ORDER BY s.rowid LIMIT 8", started.account, started.Repository)
	if err != nil {
		return nil, err
	}
	var offers []reviewScenarioOffer
	for _, entry := range byRepo[strings.ToLower(started.Repository)] {
		if !candidateIDPattern.MatchString(entry.ID) || !validReviewPath(entry.Path) || len(entry.Path) > 1024 ||
			!scenarioRuntimeMatches(policy, entry.source.Runtime) || !validComparisonAssertion(entry.source.Assertion) || !verifiedScenarioDifferential(entry.source) {
			continue
		}
		offers = append(offers, reviewScenarioOffer{ID: entry.ID, Name: entry.Name, Path: entry.Path, Title: entry.Title, Side: entry.Side})
	}
	return offers, nil
}
