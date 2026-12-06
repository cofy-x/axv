package ghcli

import (
	"context"
	"errors"
	"fmt"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

// MergeBase queries the GitHub compare API for the merge-base commit of t.BaseSHA...t.HeadSHA.
func (g Client) MergeBase(ctx context.Context, account string, t reviewmodel.Target) (string, error) {
	if !t.Valid() {
		return "", reviewmodel.ErrInvalid
	}
	token, err := g.Token(ctx, account)
	if err != nil {
		return "", err
	}
	endpoint := fmt.Sprintf("repos/%s/compare/%s...%s?per_page=1", t.Repository, t.BaseSHA, t.HeadSHA)
	var pair struct {
		Base  string
		Merge string
	}
	if err = g.api(ctx, token, &pair, nil, endpoint, "--jq", `{base:.base_commit.sha,merge:.merge_base_commit.sha}`); err != nil {
		return "", err
	}
	if pair.Base != t.BaseSHA || !reviewmodel.CommitSHA.MatchString(pair.Merge) {
		return "", errors.New("GitHub returned an inconsistent comparison base.")
	}
	return pair.Merge, nil
}
