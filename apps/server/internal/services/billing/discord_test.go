package billing

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// billingChannel is a Discord channel and the Paddle account behind it.
type billingChannel struct {
	t       *testing.T
	db      *bun.DB
	service *Service
	api     *fakePaddleAPI
	now     time.Time

	mu       sync.Mutex
	status   int
	messages []discordWebhookPayload
}

func newBillingChannel(t *testing.T) *billingChannel {
	t.Helper()
	channel := &billingChannel{t: t, db: newBillingTestDB(t), now: time.Date(2026, 12, 23, 17, 0, 0, 0, time.UTC), status: http.StatusNoContent}
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		channel.mu.Lock()
		defer channel.mu.Unlock()
		if channel.status == http.StatusNoContent {
			var message discordWebhookPayload
			if err := json.NewDecoder(request.Body).Decode(&message); err != nil {
				t.Errorf("Discord received an unreadable message: %v", err)
			}
			channel.messages = append(channel.messages, message)
		}
		writer.WriteHeader(channel.status)
	}))
	t.Cleanup(server.Close)
	_, err := channel.db.NewInsert().Model(&models.BillingCheckoutAttempt{
		CheckoutAttemptID: "chkat_1", OrganizationID: "org-1", WorkspaceID: "ws-1", UserID: "owner", Provider: ProviderPaddle,
		ProviderPriceID: "pri_founder_month", PlanID: "founder", BillingPeriod: "monthly", Status: "created", CreatedAt: channel.now, UpdatedAt: channel.now,
	}).Exec(t.Context())
	require.NoError(t, err)
	customerID, subscriptionID := "ctm_1", "sub_1"
	channel.api = &fakePaddleAPI{
		customer: &paddle.Customer{ID: customerID, Email: "owner@example.com"},
		subscription: &paddle.Subscription{
			ID: subscriptionID, CustomerID: customerID, Status: paddle.SubscriptionStatusTrialing,
			UpdatedAt:            channel.now.Format(time.RFC3339),
			CustomData:           paddle.CustomData{"checkout_id": "chkat_1"},
			Items:                []paddle.SubscriptionItem{{Recurring: true, Price: paddle.Price{ID: "pri_founder_month"}}},
			CurrentBillingPeriod: &paddle.TimePeriod{StartsAt: "2026-12-23T17:00:00Z", EndsAt: "2027-01-06T17:00:00Z"},
		},
		transaction: &paddle.Transaction{ID: "txn_1", CustomerID: &customerID, SubscriptionID: &subscriptionID, Status: paddle.TransactionStatusCompleted, CustomData: paddle.CustomData{"checkout_id": "chkat_1"}},
	}
	channel.service = NewService(channel.db, "", PaddleConfig{AppURL: "https://app.openpo.st", Plans: testCatalog()})
	channel.service.api = channel.api
	channel.service.discordNotifier = &billingDiscordNotifier{webhookURL: server.URL, client: server.Client()}
	channel.service.SetNowForTest(func() time.Time { return channel.now })
	return channel
}

func (c *billingChannel) event(eventType, entityID string) error {
	c.t.Helper()
	eventID := "evt_" + eventType + "_" + c.now.Format("150405")
	_, err := c.db.NewInsert().Model(&models.BillingWebhookEvent{EventID: eventID, Provider: ProviderPaddle, EventType: eventType, OccurredAt: c.now, ProcessedAt: c.now}).On("CONFLICT DO NOTHING").Exec(c.t.Context())
	require.NoError(c.t, err)
	payload, err := json.Marshal(map[string]any{"event_id": eventID, "event_type": eventType, "occurred_at": c.now.Format(time.RFC3339), "data": map[string]string{"id": entityID}})
	require.NoError(c.t, err)
	return c.service.HandleJob(c.t.Context(), JobTypeWebhook, string(payload))
}

// change moves time on and applies one change at Paddle, which sends the given events.
func (c *billingChannel) change(apply func(*paddle.Subscription), eventTypes ...string) {
	c.t.Helper()
	c.now = c.now.Add(time.Minute)
	apply(c.api.subscription)
	c.api.subscription.UpdatedAt = c.now.Format(time.RFC3339)
	for _, eventType := range eventTypes {
		entityID := "sub_1"
		if eventType == "transaction.completed" {
			entityID = "txn_1"
		}
		require.NoError(c.t, c.event(eventType, entityID))
	}
}

func (c *billingChannel) take() []discordEmbed {
	c.mu.Lock()
	defer c.mu.Unlock()
	embeds := make([]discordEmbed, 0, len(c.messages))
	for _, message := range c.messages {
		require.Empty(c.t, message.AllowedMentions.Parse)
		require.Len(c.t, message.Embeds, 1)
		embeds = append(embeds, message.Embeds[0])
	}
	c.messages = nil
	return embeds
}

func (c *billingChannel) dueJobs() int {
	c.t.Helper()
	count, err := c.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", JobTypeWebhook).Where("run_at > ?", c.now).Count(c.t.Context())
	require.NoError(c.t, err)
	return int(count)
}

func TestSigningUpAndStartingATrialSendsOneMessage(t *testing.T) {
	t.Parallel()
	channel := newBillingChannel(t)

	require.NoError(t, channel.event("customer.created", "ctm_1"))
	require.Equal(t, 1, channel.dueJobs(), "opening the checkout is looked at again later")
	for _, event := range [][2]string{{"subscription.created", "sub_1"}, {"subscription.trialing", "sub_1"}, {"transaction.completed", "txn_1"}, {"subscription.created", "sub_1"}} {
		require.NoError(t, channel.event(event[0], event[1]))
	}

	messages := channel.take()
	require.Len(t, messages, 1)
	require.Equal(t, "New trial: Solo, monthly", messages[0].Title)
	require.Equal(t, "**Owner Example** started a free trial. They pay $29 a month from 6 January.", messages[0].Description)
	require.Equal(t, []discordEmbedField{{Name: "Email", Value: "`owner@example.com`", Inline: true}, {Name: "Workspace", Value: "Launch", Inline: true}}, messages[0].Fields)
	require.Equal(t, "https://app.openpo.st/avatars/owner.png", messages[0].Thumbnail.URL)

	opened := channel.now
	channel.now = opened.Add(unpaidCheckoutDelay)
	payload := `{"event_id":"evt_customer.created_170000","event_type":"customer.created","data":{"id":"ctm_1"}}`
	require.NoError(t, channel.service.HandleJob(t.Context(), JobTypeWebhook, payload))
	require.Empty(t, channel.take(), "someone with a plan did not leave without paying")
}

func TestLeavingTheCheckoutSendsOneMessageAnHourLater(t *testing.T) {
	t.Parallel()
	channel := newBillingChannel(t)
	require.NoError(t, channel.event("customer.created", "ctm_1"))
	require.Empty(t, channel.take())

	channel.now = channel.now.Add(unpaidCheckoutDelay)
	payload := `{"event_id":"evt_customer.created_170000","event_type":"customer.created","data":{"id":"ctm_1"}}`
	require.NoError(t, channel.service.HandleJob(t.Context(), JobTypeWebhook, payload))
	require.NoError(t, channel.service.HandleJob(t.Context(), JobTypeWebhook, payload))

	messages := channel.take()
	require.Len(t, messages, 1)
	require.Equal(t, "Signed up, didn't start a trial", messages[0].Title)
	require.Equal(t, "**Owner Example** opened the checkout an hour ago and left without paying. They picked Solo, monthly.", messages[0].Description)
}

func TestEachPlanChangeSendsOneMessage(t *testing.T) {
	t.Parallel()
	channel := newBillingChannel(t)
	require.NoError(t, channel.event("subscription.created", "sub_1"))
	channel.take()

	channel.change(func(s *paddle.Subscription) { s.Items[0].Price.ID = "pri_founder_year" }, "subscription.updated")
	duringTrial := channel.take()
	require.Len(t, duringTrial, 1)
	require.Equal(t, "**Owner Example** moved from Solo, monthly. They pay $290 a year from 6 January.", duringTrial[0].Description)
	channel.change(func(s *paddle.Subscription) { s.Items[0].Price.ID = "pri_founder_month" }, "subscription.updated")
	channel.take()

	steps := []struct {
		title  string
		apply  func(*paddle.Subscription)
		events []string
	}{
		{"Trial became paid: Solo, monthly", func(s *paddle.Subscription) { s.Status = paddle.SubscriptionStatusActive }, []string{"subscription.updated", "transaction.completed", "subscription.activated"}},
		{"Plan changed: Solo, yearly", func(s *paddle.Subscription) { s.Items[0].Price.ID = "pri_founder_year" }, []string{"subscription.updated", "transaction.completed"}},
		{"Payment failed: Solo, yearly", func(s *paddle.Subscription) { s.Status = paddle.SubscriptionStatusPastDue }, []string{"subscription.past_due", "subscription.updated"}},
		{"Active again: Solo, yearly", func(s *paddle.Subscription) { s.Status = paddle.SubscriptionStatusActive }, []string{"subscription.updated", "subscription.activated"}},
		{"Canceling: Solo, yearly", func(s *paddle.Subscription) {
			s.ScheduledChange = &paddle.SubscriptionScheduledChange{Action: paddle.ScheduledChangeActionCancel}
		}, []string{"subscription.updated"}},
		{"Staying: Solo, yearly", func(s *paddle.Subscription) { s.ScheduledChange = nil }, []string{"subscription.updated"}},
		{"", func(*paddle.Subscription) {}, []string{"subscription.updated", "transaction.completed"}},
		{"Plan ended: Solo, yearly", func(s *paddle.Subscription) { s.Status = paddle.SubscriptionStatusCanceled }, []string{"subscription.canceled", "subscription.updated"}},
	}
	for _, step := range steps {
		channel.change(step.apply, step.events...)
		messages := channel.take()
		if step.title == "" {
			require.Empty(t, messages, "a renewal changes nothing worth a message")
			continue
		}
		require.Len(t, messages, 1, step.title)
		require.Equal(t, step.title, messages[0].Title)
	}
}

func TestDiscordOutageRetriesTheSameMessage(t *testing.T) {
	t.Parallel()
	channel := newBillingChannel(t)
	channel.status = http.StatusBadGateway
	require.Error(t, channel.event("subscription.created", "sub_1"))
	channel.status = http.StatusNoContent
	require.NoError(t, channel.event("subscription.created", "sub_1"))
	messages := channel.take()
	require.Len(t, messages, 1)
	require.Equal(t, "New trial: Solo, monthly", messages[0].Title)
}
