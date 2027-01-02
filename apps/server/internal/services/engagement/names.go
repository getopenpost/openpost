package engagement

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/uptrace/bun"
)

// namesRetry is when to ask again after a request that failed.
const namesRetry = time.Hour

type namesJob struct {
	AccountID string   `json:"account_id"`
	Authors   []string `json:"authors"`
}

// askForNames queues one request per account for the people just shown without
// a name. A page shows what is stored; the change feed announces the names. A
// person is asked for once a day, also when the network does not name them.
func (s *Service) askForNames(ctx context.Context, items []models.EngagementItem) {
	now := s.now()
	nameless := map[string][]string{}
	for _, item := range items {
		if dataretention.ExpiringNames(item.Platform) && item.AuthorRemoteID != "" && item.AuthorName == "" && !item.AuthorKnownUntil.After(now) {
			nameless[item.SocialAccountID] = append(nameless[item.SocialAccountID], item.AuthorRemoteID)
		}
	}
	for accountID, authors := range nameless {
		account, err := s.resolveRenditionAccount(ctx, accountID)
		if err != nil || account.ID == "" || s.peopleReader(ctx, account) == nil || !s.isEngagementEnabled(ctx, account.ID) {
			continue
		}
		slices.Sort(authors)
		payload, _ := json.Marshal(namesJob{AccountID: account.ID, Authors: slices.Compact(authors)})
		// The same people shown twice before the answer are one request.
		if _, _, err := jobregistry.Enqueue(ctx, s.db, jobregistry.Spec{
			Type: jobregistry.TypeEngagementNames, Payload: string(payload), RunAt: now, Coalesce: true,
			Identity: jobregistry.Identity{ScopeID: account.WorkspaceID, DedupeKey: fmt.Sprintf("%x", sha256.Sum256(payload))},
		}); err != nil {
			log.Printf("engagement: queue names for account %s: %v", account.ID, err)
		}
	}
}

// AskForNames does the same for items shown outside the Inbox.
func (s *Service) AskForNames(ctx context.Context, workspaceID string, itemIDs []string) {
	var items []models.EngagementItem
	if err := s.db.NewSelect().Model(&items).Column("platform", "social_account_id", "author_remote_id", "author_name", "author_known_until").
		Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(itemIDs)).Scan(ctx); err != nil {
		log.Printf("engagement: load people without a name: %v", err)
		return
	}
	s.askForNames(ctx, items)
}

func (s *Service) peopleReader(ctx context.Context, account models.SocialAccount) platform.PeopleReader {
	if account.PublishingConnectionID != "" {
		return nil
	}
	reader, _ := s.Adapters.ForAccount(ctx, s.db, account).(platform.PeopleReader)
	return reader
}

// nameAuthors stores who wrote. People another comment already names, or that
// were asked for today, are not asked for again.
func (s *Service) nameAuthors(ctx context.Context, input namesJob) error {
	var account models.SocialAccount
	err := s.db.NewSelect().Model(&account).Where("id = ? AND is_active = ?", input.AccountID, true).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	reader := s.peopleReader(ctx, account)
	if reader == nil || !s.isEngagementEnabled(ctx, account.ID) {
		return nil
	}
	known, err := s.knownAuthors(ctx, account, input.Authors)
	if err != nil {
		return err
	}
	var unknown []string
	for _, id := range input.Authors {
		if _, found := known[id]; !found {
			unknown = append(unknown, id)
		}
	}
	if len(unknown) > 0 {
		people, readErr := map[string]platform.PersonProfile{}, error(nil)
		token, tokenErr := s.engagementToken(ctx, account)
		if tokenErr == nil {
			people, readErr = reader.ReadPeople(ctx, token, unknown)
		}
		failed := errors.Join(tokenErr, readErr)
		if failed != nil {
			log.Printf("[Engagement] names not read account=%s platform=%s people=%d %s", account.ID, account.Platform, len(unknown), platform.ProviderErrorDiagnostic(failed))
		}
		now := s.now()
		for _, id := range unknown {
			until := now.Add(dataretention.LinkedInNameAge)
			if _, named := people[id]; !named && failed != nil {
				until = now.Add(namesRetry)
			}
			known[id] = authorOf(people[id], until)
		}
	}
	return s.storeAuthors(ctx, account, known)
}

func authorOf(person platform.PersonProfile, until time.Time) models.EngagementItem {
	return models.EngagementItem{
		AuthorName: boundedText(strings.TrimSpace(person.Name), 200), AuthorHandle: boundedText(person.Handle, 200),
		AuthorAvatarURL: string(safeExternalURL(person.AvatarURL)), AuthorKnownUntil: until,
	}
}

// knownAuthors reads what the workspace's other comments still say about them.
func (s *Service) knownAuthors(ctx context.Context, account models.SocialAccount, authors []string) (map[string]models.EngagementItem, error) {
	var rows []models.EngagementItem
	err := s.db.NewSelect().Model(&rows).DistinctOn("author_remote_id").
		Column("author_remote_id", "author_name", "author_handle", "author_avatar_url", "author_known_until").
		Where("workspace_id = ? AND platform = ? AND author_remote_id IN (?)", account.WorkspaceID, account.Platform, bun.List(authors)).
		Where("author_known_until > ?", s.now()).
		OrderExpr("author_remote_id, author_name <> '' DESC, author_known_until DESC").Scan(ctx)
	known := make(map[string]models.EngagementItem, len(rows))
	for _, row := range rows {
		known[row.AuthorRemoteID] = row
	}
	return known, err
}

func (s *Service) storeAuthors(ctx context.Context, account models.SocialAccount, authors map[string]models.EngagementItem) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, account.WorkspaceID); err != nil {
			return err
		}
		var named []inboxchanges.Change
		for id, author := range authors {
			var changed []string
			if err := tx.NewUpdate().Model((*models.EngagementItem)(nil)).
				Set("author_name = ?, author_handle = ?, author_avatar_url = ?", author.AuthorName, author.AuthorHandle, author.AuthorAvatarURL).
				Set("author_known_until = ?", author.AuthorKnownUntil).
				Where("workspace_id = ? AND platform = ? AND author_remote_id = ?", account.WorkspaceID, account.Platform, id).
				Where("author_name = '' AND (author_known_until IS NULL OR author_known_until <= ?)", s.now()).
				Returning("id").Scan(ctx, &changed); err != nil {
				return err
			}
			if author.AuthorName == "" {
				continue
			}
			for _, item := range changed {
				named = append(named, inboxchanges.Change{Kind: "engagement", EngagementID: item})
			}
		}
		return inboxchanges.Append(ctx, tx, account.WorkspaceID, named...)
	})
}
