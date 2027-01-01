package voiceprofiles

import (
	"context"
	"strings"

	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	maxOwnPosts          = 8
	ownPostCandidates    = 60
	ownPostMinCharacters = 40
	ownPostMaxCharacters = 900
	ownPostOpeningRunes  = 40
)

// ForWriting resolves the voice of every account for something that writes.
// A voice without examples learns from what its author already published.
func (s *Service) ForWriting(ctx context.Context, input ResolveInput) ([]EffectiveProfile, error) {
	resolved, err := s.Resolve(ctx, input)
	if err != nil {
		return nil, err
	}
	var posts []Example
	loaded := false
	for index := range resolved {
		if len(resolved[index].Profile.Definition.Examples) > 0 {
			continue
		}
		if !loaded {
			posts, loaded = s.ownPosts(ctx, input.Actor, input.WorkspaceID, input.AccountIDs), true
		}
		resolved[index].Profile.Definition.Examples = posts
	}
	return resolved, nil
}

// WithOwnPosts does the same for one profile chosen without accounts.
func (s *Service) WithOwnPosts(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, accountIDs []string, profile Profile) Profile {
	if len(profile.Definition.Examples) == 0 {
		profile.Definition.Examples = s.ownPosts(ctx, actor, workspaceID, accountIDs)
	}
	return profile
}

// ownPosts returns recent published posts the author wrote themselves, the
// chosen accounts' first. Posts OpenPost wrote would teach the model its own
// habits. Examples only help, so a failed read means none.
func (s *Service) ownPosts(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, accountIDs []string) []Example {
	if s == nil || s.db == nil {
		return nil
	}
	if len(accountIDs) == 0 {
		accountIDs = []string{""}
	}
	var rows []Example
	err := s.db.NewRaw(`
		SELECT text, platform FROM (
			SELECT segment.body AS text, '' AS platform, COALESCE(post.actual_run_at, post.updated_at) AS published_at,
				EXISTS (SELECT 1 FROM renditions WHERE publication_id = post.id AND social_account_id IN (?)) AS chosen
			FROM publications AS post
			JOIN publication_segments AS segment ON segment.publication_id = post.id AND segment.position = 0
			WHERE post.workspace_id = ? AND post.status = 'published' AND post.creation_source <> 'autopost'
				AND char_length(segment.body) BETWEEN ? AND ?
				AND NOT EXISTS (SELECT 1 FROM publication_builds WHERE publication_id = post.id) AND ?
			UNION ALL
			SELECT text, platform, published_at, social_account_id IN (?) AS chosen
			FROM imported_posts
			WHERE workspace_id = ? AND origin = 'external' AND provider_parent_id = ''
				AND char_length(text) BETWEEN ? AND ? AND ?
		) AS own
		ORDER BY chosen DESC, published_at DESC
		LIMIT ?`,
		bun.List(accountIDs), workspaceID, ownPostMinCharacters, ownPostMaxCharacters, externalapps.SeesPost(actor, "post.id"),
		bun.List(accountIDs), workspaceID, ownPostMinCharacters, ownPostMaxCharacters, externalapps.SeesAccount(actor, "imported_posts.social_account_id"),
		ownPostCandidates,
	).Scan(ctx, &rows)
	if err != nil {
		return nil
	}
	posts := make([]Example, 0, maxOwnPosts)
	seen := map[string]bool{}
	for _, row := range rows {
		// A repost or a second try of the same post teaches nothing new.
		opening := []rune(strings.ToLower(strings.TrimSpace(row.Text)))
		key := string(opening[:min(len(opening), ownPostOpeningRunes)])
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		posts = append(posts, row)
		if len(posts) == maxOwnPosts {
			break
		}
	}
	return posts
}
