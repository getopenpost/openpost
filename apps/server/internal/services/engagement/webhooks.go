package engagement

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/ownpostidentity"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
)

// RefreshFromWebhook queues only stored posts belonging to the receiving
// account. A bounded fallback covers provider events that omit a post ID.
func (s *Service) RefreshFromWebhook(ctx context.Context, accountID string, change json.RawMessage) error {
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).Where("id=? AND is_active=?", accountID, true).Scan(ctx); err != nil {
		return err
	}
	if !s.isEngagementEnabled(ctx, account.ID) {
		return nil
	}
	var payload struct {
		Field string `json:"field"`
		Value struct {
			ID        string `json:"id"`
			CommentID string `json:"comment_id"`
			PostID    string `json:"post_id"`
			Item      string `json:"item"`
			Verb      string `json:"verb"`
			Media     struct {
				ID string `json:"id"`
			} `json:"media"`
		} `json:"value"`
	}
	if err := json.Unmarshal(change, &payload); err != nil {
		return err
	}
	postID := strings.TrimSpace(payload.Value.PostID)
	if postID == "" {
		postID = strings.TrimSpace(payload.Value.Media.ID)
	}
	commentID := strings.TrimSpace(payload.Value.CommentID)
	if directFacebookCommentRemove(account, payload.Field, payload.Value.Item, payload.Value.Verb, commentID) {
		return s.handleFacebookWebhookCommentRemove(ctx, account, postID, commentID)
	}
	var renditions []models.Rendition
	query := s.db.NewSelect().Model(&renditions).Where("social_account_id=? AND status=? AND external_id<>''", account.ID, models.RenditionStatusPublished).Order("updated_at DESC").Limit(10)
	if postID != "" {
		query = query.Where("external_id=?", postID)
	}
	if err := query.Scan(ctx); err != nil {
		return err
	}
	if len(renditions) == 0 {
		if externalInstagramComment(account, payload.Field, postID, payload.Value.ID) {
			return s.hydrateWebhookComment(ctx, account, postID, payload.Value.ID)
		}
		if externalFacebookComment(account, payload.Field, payload.Value.Item, payload.Value.Verb, postID, commentID) {
			return s.hydrateFacebookWebhookComment(ctx, account, postID, commentID)
		}
	}

	for _, r := range renditions {
		payload, _ := json.Marshal(subjectJob{ID: r.ID})
		if _, err := s.enqueue(ctx, account.WorkspaceID, JobTypeEngagementSync, string(payload), s.now()); err != nil {
			return err
		}
	}
	return nil
}

// appendEngagementChange is called inside the same mutation transaction.
func appendEngagementChange(ctx context.Context, tx bun.IDB, item models.EngagementItem) error {
	return inboxchanges.Append(ctx, tx, item.WorkspaceID, inboxchanges.Change{Kind: "engagement", EngagementID: item.ID, Deleted: !item.DeletedAt.IsZero()})
}

func externalInstagramComment(account models.SocialAccount, field, postID, commentID string) bool {
	return account.PublishingConnectionID == "" && account.Platform == "instagram" && field == "comments" && postID != "" && commentID != ""
}

func externalFacebookComment(account models.SocialAccount, field, item, verb, postID, commentID string) bool {
	return account.PublishingConnectionID == "" &&
		account.Platform == "facebook" &&
		field == "feed" &&
		item == "comment" &&
		(verb == "add" || verb == "edited") &&
		postID != "" &&
		commentID != ""
}

func directFacebookCommentRemove(account models.SocialAccount, field, item, verb, commentID string) bool {
	return account.PublishingConnectionID == "" &&
		account.Platform == "facebook" &&
		field == "feed" &&
		item == "comment" &&
		verb == "remove" &&
		commentID != ""
}

func (s *Service) handleFacebookWebhookCommentRemove(ctx context.Context, account models.SocialAccount, postID, commentID string) error {
	return s.db.RunInTx(ctx, nil, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, account.WorkspaceID); err != nil {
			return err
		}
		current, err := s.loadActivityAuthority(txCtx, tx, account.ID)
		if errors.Is(err, errActivityInactive) {
			return nil
		}
		if err != nil {
			return err
		}
		now := s.now()
		var matchedRenditionID string
		existing, findErr := findEngagementIdentity(txCtx, tx, current.Account, commentID)
		if findErr != nil && !errors.Is(findErr, sql.ErrNoRows) {
			return findErr
		}
		if findErr == nil {
			matchedRenditionID = existing.RenditionID
			deletedComment := platform.Comment{
				ID:             existing.RemoteID,
				ConversationID: textutil.FirstNonEmpty(postID, existing.ConversationRemoteID),
				ParentID:       existing.ParentRemoteID,
				Deleted:        true,
			}
			if _, _, err := s.persistEngagementCommentWithOptions(txCtx, tx, models.Rendition{ID: existing.RenditionID}, current.Account, deletedComment, "", false, now); err != nil {
				return err
			}
		}
		if matchedRenditionID == "" && postID != "" {
			if rendition, found, err := s.findPublishedRenditionByCandidatesWithDB(txCtx, tx, current.Account, []string{postID}); err != nil {
				return err
			} else if found {
				matchedRenditionID = rendition.ID
			}
		}
		if matchedRenditionID != "" {
			payload, _ := json.Marshal(subjectJob{ID: matchedRenditionID})
			if _, _, err := jobregistry.Enqueue(txCtx, tx, jobregistry.Spec{
				Type:     JobTypeEngagementSync,
				Payload:  string(payload),
				RunAt:    now,
				Identity: jobregistry.Identity{ScopeID: current.Account.WorkspaceID},
				Coalesce: true,
			}); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Service) hydrateWebhookComment(ctx context.Context, account models.SocialAccount, postID, commentID string) error {
	ownIDs, err := ownpostidentity.LoadPublishedIDs(ctx, s.db, account)
	if err != nil {
		return err
	}
	if ownpostidentity.MatchesPublished("instagram", postID, nil, ownIDs) {
		if rendition, found, err := s.findPublishedRenditionByCandidates(ctx, account, []string{postID}); err != nil {
			return err
		} else if found {
			payload, _ := json.Marshal(subjectJob{ID: rendition.ID})
			_, err = s.enqueue(ctx, account.WorkspaceID, JobTypeEngagementSync, string(payload), s.now())
			return err
		}
		return nil
	}
	setting, effective, err := s.isExternalCommentsEffective(ctx, s.db, account)
	if err != nil {
		return err
	}
	if !effective {
		return nil
	}
	unresolved, err := ownpostidentity.HasActiveUnresolvedPublish(ctx, s.db, account, s.now())
	if err != nil {
		return err
	}
	if unresolved {
		return errExternalPublishPending
	}
	reader, ok := s.adapter(account).(platform.InstagramWebhookCommentReader)
	if !ok {
		return nil
	}
	authority, err := s.loadActivityAuthority(ctx, s.db, account.ID)
	if err != nil {
		return err
	}
	token, err := s.engagementToken(ctx, account)
	if err != nil {
		return err
	}
	comment, permalink, err := reader.ReadWebhookComment(ctx, token, account.AccountID, commentID, postID)
	if err != nil {
		return err
	}
	return s.persistExternalWebhookComment(ctx, account, authority, setting, comment, permalink, postID)
}

func (s *Service) hydrateFacebookWebhookComment(ctx context.Context, account models.SocialAccount, postID, commentID string) error {
	reader, ok := s.adapter(account).(platform.FacebookWebhookCommentReader)
	if !ok {
		return nil
	}
	authority, err := s.loadActivityAuthority(ctx, s.db, account.ID)
	if err != nil {
		return err
	}
	ownIDs, err := ownpostidentity.LoadPublishedIDs(ctx, s.db, account)
	if err != nil {
		return err
	}
	setting, effective, err := s.isExternalCommentsEffective(ctx, s.db, account)
	if err != nil {
		return err
	}
	if !effective && len(ownIDs) == 0 {
		return nil
	}
	token, err := s.engagementToken(ctx, account)
	if err != nil {
		return err
	}
	comment, permalink, postAliases, err := reader.ReadFacebookWebhookComment(ctx, token, account.AccountID, commentID, postID)
	if err != nil {
		return err
	}
	if ownpostidentity.MatchesPublished("facebook", postID, postAliases, ownIDs) {
		candidates := make([]string, 0, 1+len(postAliases))
		candidates = append(candidates, postID)
		candidates = append(candidates, postAliases...)
		if rendition, found, err := s.findPublishedRenditionByCandidates(ctx, account, candidates); err != nil {
			return err
		} else if found {
			payload, _ := json.Marshal(subjectJob{ID: rendition.ID})
			_, err = s.enqueue(ctx, account.WorkspaceID, JobTypeEngagementSync, string(payload), s.now())
			return err
		}
		return nil
	}
	if !effective {
		return nil
	}
	return s.persistExternalWebhookComment(ctx, account, authority, setting, comment, permalink, postID)
}

func webhookAuthorityMatches(current, expected activityAuthority) bool {
	return current.Account.OAuthGrantID == expected.Account.OAuthGrantID &&
		current.GrantConsentedAt.Equal(expected.GrantConsentedAt) &&
		current.FeatureDecidedAt.Equal(expected.FeatureDecidedAt) &&
		current.Account.GrantedScopes == expected.Account.GrantedScopes
}

func marshalWebhookCommentSubject(postID, permalink string) (string, error) {
	safeURL := safeExternalURL(permalink)
	if postID == "" && safeURL == "" {
		return "", nil
	}
	raw, err := json.Marshal(inboxactivity.EngagementSubject{Kind: "comment", RemoteID: postID, URL: safeURL})
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (s *Service) enqueuePublishedWebhookSyncTx(ctx context.Context, tx bun.Tx, account models.SocialAccount, postID string) error {
	rendition, found, err := s.findPublishedRenditionByCandidatesWithDB(ctx, tx, account, []string{postID})
	if err != nil || !found {
		return err
	}
	payload, _ := json.Marshal(subjectJob{ID: rendition.ID})
	_, _, err = jobregistry.Enqueue(ctx, tx, jobregistry.Spec{
		Type:     JobTypeEngagementSync,
		Payload:  string(payload),
		RunAt:    s.now(),
		Identity: jobregistry.Identity{ScopeID: account.WorkspaceID},
		Coalesce: true,
	})
	return err
}

func (s *Service) persistExternalWebhookComment(
	ctx context.Context,
	account models.SocialAccount,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	comment platform.Comment,
	permalink, postID string,
) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, account.WorkspaceID); err != nil {
			return err
		}
		current, err := s.loadActivityAuthority(ctx, tx, account.ID)
		if err != nil {
			return err
		}
		if !webhookAuthorityMatches(current, authority) {
			return errActivityChanged
		}
		latestSetting, latestEffective, err := s.isExternalCommentsEffective(ctx, tx, current.Account)
		if err != nil {
			return err
		}
		if !latestEffective || latestSetting.Generation != setting.Generation {
			return nil
		}
		ownIDs, err := ownpostidentity.LoadPublishedIDs(ctx, tx, current.Account)
		if err != nil {
			return err
		}
		if ownpostidentity.MatchesPublished(current.Account.Platform, postID, nil, ownIDs) {
			return s.enqueuePublishedWebhookSyncTx(ctx, tx, current.Account, postID)
		}
		return s.persistExternalWebhookCommentTx(ctx, tx, current.Account, latestSetting, comment, permalink, postID)
	})
}

func (s *Service) persistExternalWebhookCommentTx(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	latestSetting models.AccountExternalCommentSetting,
	comment platform.Comment,
	permalink, postID string,
) error {
	unresolved, err := ownpostidentity.HasActiveUnresolvedPublish(ctx, tx, account, s.now())
	if err != nil {
		return err
	}
	if unresolved {
		return errExternalPublishPending
	}
	normalized, err := normalizeEngagementBatch(ctx, tx, account, []platform.Comment{comment})
	if err != nil || len(normalized) == 0 {
		return err
	}
	c := normalized[0]
	c.ConversationID = textutil.FirstNonEmpty(strings.TrimSpace(c.ConversationID), postID)
	subjectJSON, err := marshalWebhookCommentSubject(postID, permalink)
	if err != nil {
		return err
	}
	now := s.now()
	commentTime := platform.ProviderTime(c.CreatedAt)
	backfilled := commentTime.IsZero() || commentTime.Before(latestSetting.EnabledAt)
	item, isNew, err := s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, c, subjectJSON, backfilled, now)
	if err != nil || item.ID == "" {
		return err
	}
	if !backfilled && isNew && !c.Deleted && s.notifications != nil {
		return s.notifyAccountActivity(ctx, tx, account, item)
	}
	return nil
}

func (s *Service) persistWebhookComment(ctx context.Context, account models.SocialAccount, authority activityAuthority, comment platform.Comment, permalink, postID string) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, account.WorkspaceID); err != nil {
			return err
		}
		current, err := s.loadActivityAuthority(ctx, tx, account.ID)
		if err != nil {
			return err
		}
		if !webhookAuthorityMatches(current, authority) {
			return errActivityChanged
		}
		normalized, err := normalizeEngagementBatch(ctx, tx, account, []platform.Comment{comment})
		if err != nil || len(normalized) == 0 {
			return err
		}
		subjectJSON, err := marshalWebhookCommentSubject(postID, permalink)
		if err != nil {
			return err
		}
		item, isNew, err := s.persistEngagementCommentWithOptions(ctx, tx, models.Rendition{}, account, normalized[0], subjectJSON, false, s.now())
		if err != nil || item.ID == "" {
			return err
		}
		if isNew && s.notifications != nil {
			return s.notifyAccountActivity(ctx, tx, account, item)
		}
		return nil
	})
}
