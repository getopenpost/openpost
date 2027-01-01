package analytics

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/stretchr/testify/require"
)

type readyChannel struct{}

func (readyChannel) DecideAccountOperation(_ context.Context, _ models.SocialAccount, op providerreadiness.Operation, _ providerreadiness.ExecutionIntent) providerreadiness.Decision {
	return providerreadiness.Decision{AnalyticsReady: op == providerreadiness.OperationAnalytics, Observable: op == providerreadiness.OperationObservation}
}

func TestChannelUpdatesTrackOnlyOptedInVerifiedDestinations(t *testing.T) {
	ctx := t.Context()
	s, a, _ := historyFixture(t)
	s.readiness = readyChannel{}
	platformtest.Add(&s.Adapters, "telegram", &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true, Content: true}})
	a.Platform = "telegram"
	a.AccountID = "-100123"
	a.CapabilityState = `{"chat_type":"channel","connection_mode":"bot"}`
	_, err := s.db.NewUpdate().Model(&a).WherePK().Exec(ctx)
	require.NoError(t, err)
	now := time.Now().UTC().Truncate(time.Second)
	s.now = func() time.Time { return now }
	_, err = s.db.NewInsert().Model(&models.TelegramConnection{SocialAccountID: a.ID, WorkspaceID: a.WorkspaceID, ChatID: a.AccountID, ChatType: "channel", InstalledAt: now, CoverageStartedAt: now, CoverageKind: "since_installation", PermissionsVerifiedAt: now, CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	post := models.BotIngressEvent{Provider: "telegram", WorkspaceID: a.WorkspaceID, SocialAccountID: a.ID, Kind: "telegram.channel_post", SubjectReference: a.AccountID, ParentReference: "55", ProviderEventID: "102", ContentText: "new post", OccurredAt: now.Add(time.Minute), CreatedAt: now.Add(time.Minute)}
	require.NoError(t, s.ObserveTelegramChannel(ctx, post))
	_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: -1})
	require.ErrorIs(t, err, ErrExternalUnsupported)
	_, err = s.TrackExternal(ctx, Actor{}, a.WorkspaceID, a.ID, "https://t.me/news/55")
	require.ErrorIs(t, err, ErrExternalUnsupported)
	st, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true})
	require.NoError(t, err)
	require.True(t, st.UpdatesOnly)
	require.Zero(t, st.Tracked)
	n, err := s.enqueueExternal(ctx, a.WorkspaceID, now, true)
	require.NoError(t, err)
	require.Zero(t, n)
	now = now.Add(3 * time.Minute)
	for _, bad := range []string{"wrong", "old", "wrong_chat"} {
		skip := post
		skip.ParentReference = "54"
		switch bad {
		case "wrong":
			skip.WorkspaceID = "another"
		case "old":
			skip.OccurredAt = now.Add(-time.Hour)
		case "wrong_chat":
			skip.SubjectReference = "-123"
		}
		require.NoError(t, s.ObserveTelegramChannel(ctx, skip))
	}
	reaction := post
	reaction.Kind = "telegram.reaction_count"
	reaction.ProviderEventID = "105"
	reaction.OccurredAt = post.OccurredAt.Add(time.Minute)
	reaction.MetricsJSON = `{"reactions":5}`
	require.NoError(t, s.ObserveTelegramChannel(ctx, post))
	require.NoError(t, s.ObserveTelegramChannel(ctx, post))
	require.NoError(t, s.ObserveTelegramChannel(ctx, reaction))
	require.NoError(t, s.ObserveTelegramChannel(ctx, reaction))
	reaction.ProviderEventID = "104"
	reaction.MetricsJSON = `{"reactions":9}`
	require.NoError(t, s.ObserveTelegramChannel(ctx, reaction))
	st, err = s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, 1, st.Tracked)
	require.Equal(t, 1, st.Measured)
	reaction.ProviderEventID = "106"
	reaction.MetricsJSON = `{"reactions":0}`
	require.NoError(t, s.ObserveTelegramChannel(ctx, reaction))
	var instants int
	require.NoError(t, s.db.NewRaw("SELECT count(DISTINCT captured_at) FROM analytics_external_snapshots").Scan(ctx, &instants))
	require.Equal(t, 2, instants)
	_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{})
	require.NoError(t, err)
	reaction.ProviderEventID = "107"
	reaction.MetricsJSON = `{"reactions":9}`
	require.NoError(t, s.ObserveTelegramChannel(ctx, reaction))
	var count int
	require.NoError(t, s.db.NewRaw("SELECT count(*) FROM analytics_external_snapshots").Scan(ctx, &count))
	require.Equal(t, 2, count)
	require.NoError(t, s.db.NewRaw("SELECT (metrics_json->>'reactions')::int FROM analytics_external_posts").Scan(ctx, &count))
	require.Equal(t, 0, count)

	// A post sent through OpenPost remains measurable without opting into external posts.
	original := seedAnalyticsPublication(t, s.db, a.WorkspaceID, "managed", post.OccurredAt)
	r := &models.Rendition{ID: "stored", PublicationID: original.ID, SocialAccountID: a.ID, Platform: a.Platform, Status: models.RenditionStatusPublished, ExternalID: "57"}
	_, err = s.db.NewInsert().Model(r).Exec(ctx)
	require.NoError(t, err)
	reaction.ParentReference = "57"
	reaction.ProviderEventID = "107"
	require.NoError(t, s.ObserveTelegramChannel(ctx, reaction))
	queued, err := s.enqueueRenditionJob(ctx, *r, a, true, now)
	require.NoError(t, err)
	require.False(t, queued)
	state, err := s.loadState(ctx, subjectRendition, r.ID)
	require.NoError(t, err)
	require.NotNil(t, state)
	require.JSONEq(t, `{"reactions":9}`, state.MetricsJSON)

	// A receipt can arrive after the channel post, for example when the
	// provider accepted a second message before the publisher checkpointed.
	_, err = s.db.NewInsert().Model(&models.TelegramPublishReceipt{
		ID: "receipt", OperationID: "publish", RenditionID: r.ID, MessageIndex: 1,
		MessageID: "55", Status: "accepted", RequestKind: "photo", AcceptedAt: post.OccurredAt,
	}).Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, s.db.NewRaw("SELECT count(*) FROM analytics_external_posts e WHERE "+notDeliveredByOpenPost).Scan(ctx, &count))
	require.Zero(t, count)
	reaction.ParentReference = "55"
	reaction.ProviderEventID = "108"
	reaction.MetricsJSON = `{"reactions":3}`
	require.NoError(t, s.ObserveTelegramChannel(ctx, reaction))
	state, err = s.loadState(ctx, subjectRendition, r.ID)
	require.NoError(t, err)
	require.JSONEq(t, `{"reactions":12}`, state.MetricsJSON)
	reaction.ProviderEventID = "109"
	reaction.MetricsJSON = `{"reactions":0}`
	require.NoError(t, s.ObserveTelegramChannel(ctx, reaction))
	state, err = s.loadState(ctx, subjectRendition, r.ID)
	require.NoError(t, err)
	require.JSONEq(t, `{"reactions":9}`, state.MetricsJSON)
}
