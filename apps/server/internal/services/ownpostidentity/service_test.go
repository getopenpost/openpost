package ownpostidentity

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func seedAccount(t *testing.T, db *bun.DB, id, platform, publishingConnID string) models.SocialAccount {
	t.Helper()
	ctx := t.Context()
	wsID := "ws-" + id
	orgID := "org-" + id
	_, err := db.NewInsert().Model(&models.Organization{ID: orgID, Name: "Org"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: wsID, OrganizationID: orgID, Name: "Workspace"}).Exec(ctx)
	require.NoError(t, err)

	account := models.SocialAccount{
		ID:             id,
		WorkspaceID:    wsID,
		Platform:       platform,
		Slug:           platform + "-" + id,
		AccountID:      "acct-" + id,
		AccessTokenEnc: []byte("tok"),
		IsActive:       true,
	}
	if publishingConnID != "" {
		_, err = db.ExecContext(ctx,
			"INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES (?, ?, 'zernio', 'u', 'w')",
			publishingConnID, wsID,
		)
		require.NoError(t, err)
		account.PublishingConnectionID = publishingConnID
		account.PublishingBackend = models.PublishingBackendZernio
		account.BackendAccountID = "z-" + id
		account.AccessTokenEnc = []byte{}
	}
	_, err = db.NewInsert().Model(&account).Exec(ctx)
	require.NoError(t, err)
	return account
}

type deliverySeedOpts struct {
	RenditionStatus string
	ExternalURL     weblink.Link
	AttemptStatus   string
	AttemptOp       string
	CreatedAt       time.Time
}

func seedDelivery(
	t *testing.T,
	db *bun.DB,
	account models.SocialAccount,
	suffix string,
	state string,
	externalID string,
	providerRef string,
	attemptCreatedAt time.Time,
	updatedAt time.Time,
	opts ...deliverySeedOpts,
) {
	t.Helper()
	ctx := t.Context()
	opt := deliverySeedOpts{
		RenditionStatus: models.RenditionStatusScheduled,
		AttemptStatus:   "sending",
		AttemptOp:       "publish",
		CreatedAt:       attemptCreatedAt,
	}
	if len(opts) > 0 {
		o := opts[0]
		if o.RenditionStatus != "" {
			opt.RenditionStatus = o.RenditionStatus
		}
		if o.ExternalURL != "" {
			opt.ExternalURL = o.ExternalURL
		}
		if o.AttemptStatus != "" {
			opt.AttemptStatus = o.AttemptStatus
		}
		if o.AttemptOp != "" {
			opt.AttemptOp = o.AttemptOp
		}
		if !o.CreatedAt.IsZero() {
			opt.CreatedAt = o.CreatedAt
		}
	}

	pubID := "pub-" + suffix
	rendID := "rend-" + suffix
	authID := "auth-" + suffix
	attemptID := "attempt-" + suffix
	deliveryID := "delivery-" + suffix

	_, err := db.NewInsert().Model(&models.Publication{
		ID:          pubID,
		WorkspaceID: account.WorkspaceID,
		Status:      models.PublicationStatusScheduled,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID:              rendID,
		PublicationID:   pubID,
		SocialAccountID: account.ID,
		TargetKey:       "rendition",
		Platform:        account.Platform,
		Status:          opt.RenditionStatus,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.PublicationAuthorization{
		ID:                  authID,
		BatchID:             "batch-" + suffix,
		WorkspaceID:         account.WorkspaceID,
		PublicationID:       pubID,
		RenditionID:         rendID,
		SocialAccountID:     account.ID,
		TargetKey:           "rendition",
		Action:              "publish",
		ActorOrigin:         "legacy",
		ActorUserID:         "user-1",
		PublicationRevision: 1,
		ContentHash:         "sha256:content",
		MediaHash:           "sha256:media",
		SettingsHash:        "sha256:settings",
		PolicyMode:          "immediate",
		ConfirmedAt:         attemptCreatedAt,
		ScheduledAt:         attemptCreatedAt,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ProviderWriteAttempt{
		ID:                 attemptID,
		AuthorizationID:    authID,
		OperationID:        "op-" + suffix,
		AttemptNumber:      1,
		WorkspaceID:        account.WorkspaceID,
		PublicationID:      pubID,
		RenditionID:        rendID,
		SocialAccountID:    account.ID,
		TargetKey:          "rendition",
		Provider:           account.Platform,
		Operation:          opt.AttemptOp,
		PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		Status:             opt.AttemptStatus,
		SubmissionState:    "pending",
		ProviderReference:  providerRef,
		ExternalID:         externalID,
		ExternalURL:        opt.ExternalURL,
		RetrySafety:        "reconcile_only",
		CreatedAt:          attemptCreatedAt,
		UpdatedAt:          updatedAt,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ProviderDelivery{
		ID:                      deliveryID,
		WorkspaceID:             account.WorkspaceID,
		PublicationID:           pubID,
		RenditionID:             rendID,
		SocialAccountID:         account.ID,
		TargetKey:               "rendition",
		Provider:                account.Platform,
		State:                   state,
		CurrentAttemptID:        attemptID,
		CurrentAttemptNumber:    1,
		CurrentAttemptCreatedAt: attemptCreatedAt,
		ExternalID:              externalID,
		ExternalURL:             opt.ExternalURL,
		CreatedAt:               opt.CreatedAt,
		UpdatedAt:               updatedAt,
	}).Exec(ctx)
	require.NoError(t, err)
}

func TestLoadPublishedIDsAndMatchesBlueskyJSONAndATURI(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)

	account := seedAccount(t, db, "bsky-1", "bluesky", "")
	_, err := db.NewInsert().Model(&models.Publication{
		ID:          "pub-bsky",
		WorkspaceID: account.WorkspaceID,
		Status:      models.PublicationStatusPublished,
		CreatedAt:   now,
		UpdatedAt:   now,
	}).Exec(ctx)
	require.NoError(t, err)

	bskyJSON := `{"uri":"at://did:plc:owner/app.bsky.feed.post/3k2a","cid":"bafyreia"}`
	_, err = db.NewInsert().Model(&models.Rendition{
		ID:              "rend-bsky",
		PublicationID:   "pub-bsky",
		SocialAccountID: account.ID,
		Platform:        "bluesky",
		Status:          models.RenditionStatusPublished,
		ExternalID:      bskyJSON,
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.PublicationSegment{
		ID:            "pub-seg-bsky",
		PublicationID: "pub-bsky",
		Position:      0,
		Body:          "hello",
	}).Exec(ctx)
	require.NoError(t, err)

	segJSON := `{"uri":"at://did:plc:owner/app.bsky.feed.post/3k2b","cid":"bafyreib"}`
	_, err = db.NewInsert().Model(&models.RenditionSegment{
		ID:                   "seg-bsky",
		RenditionID:          "rend-bsky",
		PublicationSegmentID: "pub-seg-bsky",
		Position:             0,
		Status:               "published",
		ExternalID:           segJSON,
	}).Exec(ctx)
	require.NoError(t, err)

	ownIDs, err := LoadPublishedIDs(ctx, db, account)
	require.NoError(t, err)

	// Matches AT URI directly against JSON-stored rendition and segment IDs.
	require.True(t, MatchesPublished("bluesky", "at://did:plc:owner/app.bsky.feed.post/3k2a", nil, ownIDs))
	require.True(t, MatchesPublished("bluesky", "at://did:plc:owner/app.bsky.feed.post/3k2b", nil, ownIDs))
	// Matches when candidate itself is JSON-encoded with a different CID.
	require.True(t, MatchesPublished("bluesky", `{"uri":"at://did:plc:owner/app.bsky.feed.post/3k2a","cid":"other"}`, nil, ownIDs))
	// Unrelated post does not match.
	require.False(t, MatchesPublished("bluesky", "at://did:plc:owner/app.bsky.feed.post/9z9z", nil, ownIDs))
}

func TestLoadPublishedIDsAndMatchesFacebookAliasesTikTokURLsInstagramCSVAndWriteAttempts(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)

	t.Run("facebook photo alias matches stored rendition", func(t *testing.T) {
		account := seedAccount(t, db, "fb-1", "facebook", "")
		_, err := db.NewInsert().Model(&models.Publication{
			ID:          "pub-fb",
			WorkspaceID: account.WorkspaceID,
			Status:      models.PublicationStatusPublished,
			CreatedAt:   now,
			UpdatedAt:   now,
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Rendition{
			ID:              "rend-fb",
			PublicationID:   "pub-fb",
			SocialAccountID: account.ID,
			Platform:        "facebook",
			Status:          models.RenditionStatusPublished,
			ExternalID:      "photo-999",
		}).Exec(ctx)
		require.NoError(t, err)

		ownIDs, err := LoadPublishedIDs(ctx, db, account)
		require.NoError(t, err)
		require.True(t, MatchesPublished("facebook", "page_123_feed_456", []string{"photo-999"}, ownIDs))
		require.False(t, MatchesPublished("facebook", "page_123_feed_789", []string{"photo-other"}, ownIDs))
	})

	t.Run("tiktok external_id and external_url across all four tables normalize to numeric video ID", func(t *testing.T) {
		account := seedAccount(t, db, "tt-1", "tiktok", "")
		// Delivery with share URL in external_id.
		seedDelivery(t, db, account, "tt-share", "live", "https://www.tiktok.com/@creator/video/7123456789012345678", "", now.Add(-time.Hour), now)
		// Delivery with publish_id in external_id and share URL in external_url.
		seedDelivery(t, db, account, "tt-url", "live", "v_pub_file~v2-1.1234", "", now.Add(-time.Hour), now, deliverySeedOpts{
			ExternalURL:   "https://www.tiktok.com/@creator/video/7222222222222222222",
			AttemptStatus: "accepted",
		})
		// Rendition + segment with share URLs in external_url only (external_id empty).
		_, err := db.NewInsert().Model(&models.Publication{
			ID:          "pub-tt-rend",
			WorkspaceID: account.WorkspaceID,
			Status:      models.PublicationStatusPublished,
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Rendition{
			ID:              "rend-tt-only-url",
			PublicationID:   "pub-tt-rend",
			SocialAccountID: account.ID,
			Platform:        "tiktok",
			Status:          models.RenditionStatusPublished,
			ExternalURL:     "https://www.tiktok.com/@creator/video/7333333333333333333",
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.PublicationSegment{
			ID:            "pseg-tt-url",
			PublicationID: "pub-tt-rend",
			Position:      0,
			Body:          "hello",
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.RenditionSegment{
			ID:                   "rseg-tt-url",
			RenditionID:          "rend-tt-only-url",
			PublicationSegmentID: "pseg-tt-url",
			Position:             0,
			Status:               "published",
			ExternalURL:          "https://www.tiktok.com/@creator/photo/7444444444444444444",
		}).Exec(ctx)
		require.NoError(t, err)
		// Accepted provider_write_attempt only (no delivery row) with share URL in external_url.
		_, err = db.NewInsert().Model(&models.ProviderWriteAttempt{
			ID:                 "attempt-tt-only",
			OperationID:        "op-tt-only",
			AttemptNumber:      1,
			WorkspaceID:        account.WorkspaceID,
			SocialAccountID:    account.ID,
			TargetKey:          "rendition",
			Provider:           "tiktok",
			Operation:          "publish",
			PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			Status:             "accepted",
			SubmissionState:    "accepted",
			ExternalURL:        "https://www.tiktok.com/@creator/video/7555555555555555555",
			RetrySafety:        "never",
			CreatedAt:          now,
			UpdatedAt:          now,
		}).Exec(ctx)
		require.NoError(t, err)

		ownIDs, err := LoadPublishedIDs(ctx, db, account)
		require.NoError(t, err)
		require.True(t, MatchesPublished("tiktok", "7123456789012345678", nil, ownIDs))
		require.True(t, MatchesPublished("tiktok", "7222222222222222222", nil, ownIDs))
		require.True(t, MatchesPublished("tiktok", "7333333333333333333", nil, ownIDs))
		require.True(t, MatchesPublished("tiktok", "7444444444444444444", nil, ownIDs))
		require.True(t, MatchesPublished("tiktok", "7555555555555555555", nil, ownIDs))
		require.True(t, MatchesPublished("tiktok", "other", []string{"https://www.tiktok.com/@creator/video/7123456789012345678"}, ownIDs))
		require.False(t, MatchesPublished("tiktok", "7999999999999999999", nil, ownIDs))
	})

	t.Run("instagram splits comma-separated IDs and loads accepted publish/reply write attempts", func(t *testing.T) {
		account := seedAccount(t, db, "ig-csv", "instagram", "")
		_, err := db.NewInsert().Model(&models.Publication{
			ID:          "pub-ig-csv",
			WorkspaceID: account.WorkspaceID,
			Status:      models.PublicationStatusPublished,
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Rendition{
			ID:              "rend-ig-csv",
			PublicationID:   "pub-ig-csv",
			SocialAccountID: account.ID,
			Platform:        "instagram",
			Status:          models.RenditionStatusPublished,
			ExternalID:      "179001, 179002 ,179003",
		}).Exec(ctx)
		require.NoError(t, err)

		for _, att := range []*models.ProviderWriteAttempt{
			{
				ID: "att-pub-ok", OperationID: "op-pub-ok", AttemptNumber: 1,
				WorkspaceID: account.WorkspaceID, SocialAccountID: account.ID, TargetKey: "rendition",
				Provider: "instagram", Operation: "publish",
				PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
				Status:             "accepted", SubmissionState: "accepted", ExternalID: "179010", RetrySafety: "never",
			},
			{
				ID: "att-reply-ok", OperationID: "op-reply-ok", AttemptNumber: 1,
				WorkspaceID: account.WorkspaceID, SocialAccountID: account.ID, TargetKey: "comment",
				Provider: "instagram", Operation: "reply",
				PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
				Status:             "accepted", SubmissionState: "accepted", ExternalID: "179011", RetrySafety: "never",
			},
			{
				ID: "att-sending-skip", OperationID: "op-sending", AttemptNumber: 1,
				WorkspaceID: account.WorkspaceID, SocialAccountID: account.ID, TargetKey: "rendition",
				Provider: "instagram", Operation: "publish",
				PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
				Status:             "sending", SubmissionState: "pending", ExternalID: "179099", RetrySafety: "never",
			},
			{
				ID: "att-delete-skip", OperationID: "op-delete", AttemptNumber: 1,
				WorkspaceID: account.WorkspaceID, SocialAccountID: account.ID, TargetKey: "rendition",
				Provider: "instagram", Operation: "delete",
				PayloadFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
				Status:             "accepted", SubmissionState: "accepted", ExternalID: "179098", RetrySafety: "never",
			},
		} {
			_, err = db.NewInsert().Model(att).Exec(ctx)
			require.NoError(t, err)
		}

		ownIDs, err := LoadPublishedIDs(ctx, db, account)
		require.NoError(t, err)
		require.True(t, MatchesPublished("instagram", "179001", nil, ownIDs))
		require.True(t, MatchesPublished("instagram", "179002", nil, ownIDs))
		require.True(t, MatchesPublished("instagram", "179003", nil, ownIDs))
		require.True(t, MatchesPublished("instagram", "179010", nil, ownIDs))
		require.True(t, MatchesPublished("instagram", "179011", nil, ownIDs))
		require.False(t, MatchesPublished("instagram", "179099", nil, ownIDs))
		require.False(t, MatchesPublished("instagram", "179098", nil, ownIDs))
	})
}

func TestHasUnresolvedOverlapAndActivePublish(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 5, 14, 0, 0, 0, time.UTC)

	t.Run("Zernio matches unresolved deliveries with or without provider_reference and excludes queued/rejected/resolved", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		account := seedAccount(t, db, "z-yt-1", "youtube", "pc-yt-1")

		// Submitted without provider_reference checkpointed yet -> must match.
		seedDelivery(t, db, account, "z-submitted-noref", "submitted", "", "", now.Add(-2*time.Minute), now.Add(-time.Minute))

		overlap, err := HasUnresolvedOverlap(ctx, db, account, now.Add(-30*time.Second), now)
		require.NoError(t, err)
		require.True(t, overlap)

		active, err := HasActiveUnresolvedPublish(ctx, db, account, now)
		require.NoError(t, err)
		require.True(t, active)

		// Published well before the delivery started -> false.
		overlap, err = HasUnresolvedOverlap(ctx, db, account, now.Add(-10*time.Minute), now)
		require.NoError(t, err)
		require.False(t, overlap)
	})

	t.Run("ignores queued, rejected, already-resolved, and failed/draft settled renditions", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		account := seedAccount(t, db, "z-li-1", "linkedin", "pc-li-1")

		seedDelivery(t, db, account, "z-queued", "queued", "", "", now.Add(-2*time.Minute), now.Add(-time.Minute))
		seedDelivery(t, db, account, "z-rejected", "rejected", "", "post:def", now.Add(-2*time.Minute), now.Add(-time.Minute))
		seedDelivery(t, db, account, "z-resolved", "live", "urn:li:share:12345", "post:abc", now.Add(-2*time.Minute), now.Add(-time.Minute))
		seedDelivery(t, db, account, "z-failed-rend", "submitted", "", "", now.Add(-2*time.Minute), now.Add(-time.Minute), deliverySeedOpts{
			RenditionStatus: models.RenditionStatusFailed,
		})
		seedDelivery(t, db, account, "z-draft-rend", "processing", "", "post:draft", now.Add(-2*time.Minute), now.Add(-time.Minute), deliverySeedOpts{
			RenditionStatus: models.RenditionStatusDraft,
		})

		overlap, err := HasUnresolvedOverlap(ctx, db, account, now.Add(-30*time.Second), now)
		require.NoError(t, err)
		require.False(t, overlap)

		active, err := HasActiveUnresolvedPublish(ctx, db, account, now)
		require.NoError(t, err)
		require.False(t, active)
	})

	t.Run("direct IG includes submitted and respects 15-minute cap", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		account := seedAccount(t, db, "direct-ig-sub", "instagram", "")

		// Stuck submitted delivery started 20m ago (exceeds 15m cap).
		seedDelivery(t, db, account, "ig-stuck-sub", "submitted", "", "", now.Add(-20*time.Minute), now.Add(-19*time.Minute))

		// Post at now-30s is outside the 15-minute cap -> false.
		overlap, err := HasUnresolvedOverlap(ctx, db, account, now.Add(-30*time.Second), now)
		require.NoError(t, err)
		require.False(t, overlap)

		// Post at now-10m IS inside [now-20m, now-5m] -> true.
		overlap, err = HasUnresolvedOverlap(ctx, db, account, now.Add(-10*time.Minute), now)
		require.NoError(t, err)
		require.True(t, overlap)

		// No longer active at now.
		active, err := HasActiveUnresolvedPublish(ctx, db, account, now)
		require.NoError(t, err)
		require.False(t, active)
	})

	t.Run("processing caps at 24h while TikTok awaiting_user keeps 30-day horizon", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		zernioAcct := seedAccount(t, db, "z-fb-cap", "facebook", "pc-fb-cap")
		directTT := seedAccount(t, db, "direct-tt-wait", "tiktok", "")

		// 25h-old processing delivery on Zernio -> capped at 24h from start (now-1h).
		seedDelivery(t, db, zernioAcct, "z-old-proc", "processing", "", "job:old", now.Add(-25*time.Hour), now)
		// 25h-old awaiting_user on non-TikTok -> also capped at 24h.
		seedDelivery(t, db, zernioAcct, "z-old-wait", "awaiting_user", "", "job:wait", now.Add(-25*time.Hour), now)

		overlap, err := HasUnresolvedOverlap(ctx, db, zernioAcct, now.Add(-30*time.Second), now)
		require.NoError(t, err)
		require.False(t, overlap)
		active, err := HasActiveUnresolvedPublish(ctx, db, zernioAcct, now)
		require.NoError(t, err)
		require.False(t, active)
		// Post published within the 24h window still overlaps.
		overlap, err = HasUnresolvedOverlap(ctx, db, zernioAcct, now.Add(-10*time.Hour), now)
		require.NoError(t, err)
		require.True(t, overlap)

		// 10-day-old TikTok awaiting_user -> 30-day horizon still covers now.
		seedDelivery(t, db, directTT, "tt-await", "awaiting_user", "v_pub_file~v2-1.abc", "", now.AddDate(0, 0, -10), now.AddDate(0, 0, -10))
		overlap, err = HasUnresolvedOverlap(ctx, db, directTT, now.Add(-30*time.Second), now)
		require.NoError(t, err)
		require.True(t, overlap)
		active, err = HasActiveUnresolvedPublish(ctx, db, directTT, now)
		require.NoError(t, err)
		require.True(t, active)
	})

	t.Run("start uses earlier of CreatedAt and CurrentAttemptCreatedAt", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		account := seedAccount(t, db, "z-retry-1", "youtube", "pc-retry-1")

		// Delivery originally created 20m ago; retry attempt started 2m ago.
		seedDelivery(t, db, account, "z-retry", "processing", "", "job:retry", now.Add(-2*time.Minute), now.Add(-time.Minute), deliverySeedOpts{
			CreatedAt: now.Add(-20 * time.Minute),
		})

		// Post published during attempt 1 (15m ago) must still overlap.
		overlap, err := HasUnresolvedOverlap(ctx, db, account, now.Add(-15*time.Minute), now)
		require.NoError(t, err)
		require.True(t, overlap)
	})

	t.Run("HasAnyUnresolvedOverlap defaults zero now and ignores 31-day-old deliveries", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		account := seedAccount(t, db, "z-old-1", "facebook", "pc-fb-1")

		seedDelivery(t, db, account, "z-stale", "processing", "", "post:stale", now.AddDate(0, 0, -31), now)

		overlap, err := HasUnresolvedOverlap(ctx, db, account, now.Add(-30*time.Second), now)
		require.NoError(t, err)
		require.False(t, overlap)

		// Zero now should default to current UTC time rather than treating epoch as now.
		recentNow := time.Now().UTC()
		seedDelivery(t, db, account, "z-live-now", "submitted", "", "", recentNow.Add(-time.Minute), recentNow)
		overlap, err = HasAnyUnresolvedOverlap(ctx, db, account, []time.Time{recentNow.Add(-10 * time.Second)}, time.Time{})
		require.NoError(t, err)
		require.True(t, overlap)
	})

	t.Run("direct non-IG/TikTok accounts do not trigger overlap or active publish", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		account := seedAccount(t, db, "direct-yt-1", "youtube", "")

		seedDelivery(t, db, account, "d-yt", "processing", "", "ref-1", now.Add(-2*time.Minute), now)

		overlap, err := HasUnresolvedOverlap(ctx, db, account, now.Add(-30*time.Second), now)
		require.NoError(t, err)
		require.False(t, overlap)

		active, err := HasActiveUnresolvedPublish(ctx, db, account, now)
		require.NoError(t, err)
		require.False(t, active)
	})

	t.Run("HasActiveUnresolvedPublish ignores settled manual_resolution and live deliveries", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		account := seedAccount(t, db, "z-settled-1", "instagram", "pc-settled-1")

		seedDelivery(t, db, account, "z-man", "manual_resolution", "", "", now.Add(-5*time.Minute), now.Add(-4*time.Minute))
		seedDelivery(t, db, account, "z-live-empty", "live", "", "", now.Add(-5*time.Minute), now.Add(-4*time.Minute))

		active, err := HasActiveUnresolvedPublish(ctx, db, account, now)
		require.NoError(t, err)
		require.False(t, active)
	})
}
