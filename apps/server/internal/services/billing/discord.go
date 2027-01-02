package billing

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/openpost/backend/internal/discordwebhook"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
)

const (
	discordGood    = 0x2ECC71
	discordWarning = 0xF1C40F
	discordBad     = 0xE74C3C
	discordNeutral = 0x3498DB
)

// Paddle creates a customer when someone opens the checkout, before any payment.
const eventCustomerCreated = "customer.created"

// unpaidCheckoutDelay is how long someone has to pay before the billing channel
// hears that they left. Paying within it produces only the message about the plan.
const unpaidCheckoutDelay = time.Hour

type billingDiscordNotifier struct {
	delivery   discordwebhook.Delivery
	webhookURL string
	client     *http.Client
}

type discordWebhookPayload struct {
	Username        string          `json:"username,omitempty"`
	AllowedMentions discordMentions `json:"allowed_mentions"`
	Embeds          []discordEmbed  `json:"embeds"`
}

type discordMentions struct {
	Parse []string `json:"parse"`
}

type discordEmbed struct {
	Title       string                 `json:"title"`
	Description string                 `json:"description,omitempty"`
	Color       int                    `json:"color"`
	Timestamp   string                 `json:"timestamp,omitempty"`
	Fields      []discordEmbedField    `json:"fields,omitempty"`
	Thumbnail   *discordEmbedThumbnail `json:"thumbnail,omitempty"`
}

type discordEmbedField struct {
	Name   string `json:"name"`
	Value  string `json:"value"`
	Inline bool   `json:"inline,omitempty"`
}

type discordEmbedThumbnail struct {
	URL string `json:"url"`
}

func newBillingDiscordNotifier(webhookURL string) (*billingDiscordNotifier, error) {
	webhookURL = strings.TrimSpace(webhookURL)
	if err := validateBillingDiscordWebhookURL(webhookURL); err != nil {
		return nil, err
	}
	if webhookURL == "" {
		return nil, nil
	}
	return &billingDiscordNotifier{webhookURL: webhookURL, client: discordwebhook.NewClient()}, nil
}

func validateBillingDiscordWebhookURL(rawURL string) error {
	if rawURL == "" {
		return nil
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Hostname() == "" {
		return fmt.Errorf("billing Discord webhook URL must be an HTTPS Discord webhook URL")
	}
	host := strings.ToLower(parsed.Hostname())
	if host != "discord.com" && host != "discordapp.com" {
		return fmt.Errorf("billing Discord webhook URL must use discord.com or discordapp.com")
	}
	if !strings.HasPrefix(parsed.EscapedPath(), "/api/webhooks/") {
		return fmt.Errorf("billing Discord webhook URL must point to a Discord webhook")
	}
	return nil
}

// announceBillingEvent tells the billing channel about a change once. Paddle
// sends several events for one change, so an event only means "look again":
// the message comes from what is different, never from the event itself.
func (s *Service) announceBillingEvent(ctx context.Context, event paddleEvent, payload string, subscription *paddle.Subscription) error {
	if s.discordInitErr != nil {
		return configurationError("initializing billing Discord notifier: %v", s.discordInitErr)
	}
	if s.discordNotifier == nil {
		return nil
	}
	if event.EventType == eventCustomerCreated {
		return s.announceUnpaidCheckout(ctx, event, payload)
	}
	if subscription != nil {
		return s.announceSubscription(ctx, subscription.ID)
	}
	return nil
}

// announcedSubscription is what the billing channel was last told.
type announcedSubscription struct {
	SubscriptionID string `json:"subscription_id"`
	PriceID        string `json:"price_id"`
	Status         string `json:"status"`
	Canceling      bool   `json:"canceling"`
}

func (s *Service) announceSubscription(ctx context.Context, subscriptionID string) error {
	var stored models.BillingSubscription
	err := s.db.NewSelect().Model(&stored).Where("provider = ?", ProviderPaddle).Where("provider_subscription_id = ?", subscriptionID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("loading subscription for Discord: %w", err)
	}
	var before announcedSubscription
	if err := json.Unmarshal([]byte(stored.Announced), &before); err != nil {
		return fmt.Errorf("reading what Discord was told about a subscription: %w", err)
	}
	after := announcedSubscription{
		SubscriptionID: stored.ProviderSubscriptionID, PriceID: stored.ProviderPriceID,
		Status: stored.Status, Canceling: stored.CancelAtPeriodEnd,
	}
	if before == after {
		return nil
	}
	person, err := s.subscriptionPerson(ctx, stored)
	if err != nil {
		return err
	}
	// Several events for one change can run at the same time. Only the one that
	// records the change sends the message.
	claimed, err := s.recordAnnouncement(ctx, stored.OrganizationID, before, after)
	if err != nil || !claimed {
		return err
	}
	embed := s.subscriptionNews(before, after, stored, person.who())
	if err := s.sendBillingNews(ctx, embed, person); err != nil {
		// Give the change back, so the retry sends it.
		_, undoErr := s.recordAnnouncement(context.WithoutCancel(ctx), stored.OrganizationID, after, before)
		return errors.Join(err, undoErr)
	}
	return nil
}

func (s *Service) recordAnnouncement(ctx context.Context, organizationID string, from, to announcedSubscription) (bool, error) {
	fromJSON, err := json.Marshal(from)
	if err != nil {
		return false, err
	}
	toJSON, err := json.Marshal(to)
	if err != nil {
		return false, err
	}
	update := s.db.NewUpdate().Model((*models.BillingSubscription)(nil)).
		Set("announced = ?::jsonb", string(toJSON)).
		Where("organization_id = ?", organizationID)
	if from == (announcedSubscription{}) {
		update = update.WhereGroup(" AND ", func(query *bun.UpdateQuery) *bun.UpdateQuery {
			return query.Where("announced = '{}'::jsonb").WhereOr("announced = ?::jsonb", string(fromJSON))
		})
	} else {
		update = update.Where("announced = ?::jsonb", string(fromJSON))
	}
	result, err := update.Exec(ctx)
	if err != nil {
		return false, fmt.Errorf("recording what Discord was told about a subscription: %w", err)
	}
	rows, err := result.RowsAffected()
	return rows == 1, err
}

// subscriptionNews says what changed since the last message, most important first.
func (s *Service) subscriptionNews(before, after announcedSubscription, stored models.BillingSubscription, who string) discordEmbed {
	plan := s.planLabel(after.PriceID, stored.PlanID)
	price := s.priceLabel(after.PriceID)
	until := ""
	if !stored.CurrentPeriodEnd.IsZero() {
		until = stored.CurrentPeriodEnd.UTC().Format("2 January")
	}
	status := paddle.SubscriptionStatus(after.Status)
	was := paddle.SubscriptionStatus(before.Status)
	switch {
	case before.SubscriptionID != after.SubscriptionID && status == paddle.SubscriptionStatusTrialing:
		return discordEmbed{Title: "New trial: " + plan, Description: sentences(who+" started a free trial.", ifSet(until, "They pay "+textutil.FirstNonEmpty(price, "for it")+" from "+until+".")), Color: discordGood}
	case before.SubscriptionID != after.SubscriptionID && status == paddle.SubscriptionStatusActive:
		return discordEmbed{Title: "New customer: " + plan, Description: sentences(who+" subscribed and paid.", ifSet(price, "They pay "+price+".")), Color: discordGood}
	case before.Status != after.Status || before.SubscriptionID != after.SubscriptionID:
		return subscriptionStatusNews(was, status, who, plan, price)
	case !before.Canceling && after.Canceling:
		return discordEmbed{Title: "Canceling: " + plan, Description: sentences(who+" canceled.", ifSet(until, "Their plan works until "+until+".")), Color: discordWarning}
	case before.Canceling && !after.Canceling:
		return discordEmbed{Title: "Staying: " + plan, Description: who + " took back the cancellation.", Color: discordGood}
	default:
		starts := " now."
		if status == paddle.SubscriptionStatusTrialing && until != "" {
			starts = " from " + until + "."
		}
		return discordEmbed{Title: "Plan changed: " + plan, Description: sentences(who+" moved from "+s.planLabel(before.PriceID, "")+".", ifSet(price, "They pay "+price+starts)), Color: discordNeutral}
	}
}

func subscriptionStatusNews(was, status paddle.SubscriptionStatus, who, plan, price string) discordEmbed {
	switch status {
	case paddle.SubscriptionStatusCanceled:
		if was == paddle.SubscriptionStatusTrialing {
			return discordEmbed{Title: "Trial ended without paying: " + plan, Description: who + " canceled during the trial and has no plan now.", Color: discordBad}
		}
		return discordEmbed{Title: "Plan ended: " + plan, Description: who + " canceled and has no plan now.", Color: discordBad}
	case paddle.SubscriptionStatusPastDue:
		return discordEmbed{Title: "Payment failed: " + plan, Description: who + "'s payment didn't go through. Paddle will try again.", Color: discordBad}
	case paddle.SubscriptionStatusPaused:
		return discordEmbed{Title: "Paused: " + plan, Description: who + "'s plan is paused.", Color: discordWarning}
	case paddle.SubscriptionStatusActive:
		if was == paddle.SubscriptionStatusTrialing {
			return discordEmbed{Title: "Trial became paid: " + plan, Description: sentences(who+"'s trial is over and the first payment went through.", ifSet(price, "They pay "+price+".")), Color: discordGood}
		}
		return discordEmbed{Title: "Active again: " + plan, Description: who + "'s plan is active again.", Color: discordGood}
	default:
		return discordEmbed{Title: "Plan is " + strings.ReplaceAll(string(status), "_", " ") + ": " + plan, Description: who + "'s plan changed status.", Color: discordNeutral}
	}
}

// announceUnpaidCheckout waits before it says anything: most people who open the
// checkout pay within minutes, and then the message about their plan is enough.
func (s *Service) announceUnpaidCheckout(ctx context.Context, event paddleEvent, payload string) error {
	var recorded models.BillingWebhookEvent
	if err := s.db.NewSelect().Model(&recorded).Where("event_id = ?", event.EventID).Scan(ctx); err != nil {
		return fmt.Errorf("loading recorded Paddle webhook event: %w", err)
	}
	if !recorded.DiscordNotificationSentAt.IsZero() {
		return nil
	}
	if due := recorded.ProcessedAt.Add(unpaidCheckoutDelay); s.now().Before(due) {
		return enqueueWebhookJob(ctx, s.db, []byte(payload), due.UTC())
	}
	var customer models.BillingCustomer
	if err := s.db.NewSelect().Model(&customer).Where("provider = ?", ProviderPaddle).Where("provider_customer_id = ?", eventEntityID(event.Data)).Scan(ctx); err != nil {
		return fmt.Errorf("loading Paddle customer for Discord: %w", err)
	}
	person, attempt, err := s.customerPerson(ctx, customer)
	if err != nil {
		return err
	}
	if attempt.OrganizationID != "" {
		subscribed, err := s.db.NewSelect().Model((*models.BillingSubscription)(nil)).Where("organization_id = ?", attempt.OrganizationID).Exists(ctx)
		if err != nil {
			return fmt.Errorf("checking for a plan before a Discord message: %w", err)
		}
		if subscribed {
			return nil
		}
	}
	picked := ""
	if attempt.PlanID != "" {
		picked = "They picked " + s.planLabel(attempt.ProviderPriceID, attempt.PlanID) + "."
	}
	embed := discordEmbed{
		Title:       "Signed up, didn't start a trial",
		Description: sentences(person.who()+" opened the checkout an hour ago and left without paying.", picked),
		Color:       discordWarning,
	}
	if err := s.sendBillingNews(ctx, embed, person); err != nil {
		return err
	}
	_, err = s.db.NewUpdate().Model((*models.BillingWebhookEvent)(nil)).
		Set("discord_notification_sent_at = ?", s.now().UTC()).
		Where("event_id = ?", event.EventID).Exec(ctx)
	if err != nil {
		return fmt.Errorf("marking Paddle webhook Discord notification sent: %w", err)
	}
	return nil
}

func (s *Service) sendBillingNews(ctx context.Context, embed discordEmbed, person billingPerson) error {
	embed.Timestamp = s.now().UTC().Format(time.RFC3339)
	for _, field := range []discordEmbedField{
		{Name: "Email", Value: discordwebhook.CodeText(person.email), Inline: true},
		{Name: "Workspace", Value: discordwebhook.PlainText(person.workspace), Inline: true},
	} {
		// Discord rejects a field without a value.
		if field.Value != "" {
			embed.Fields = append(embed.Fields, field)
		}
	}
	if person.avatarURL != "" {
		embed.Thumbnail = &discordEmbedThumbnail{URL: person.avatarURL}
	}
	return s.discordNotifier.delivery.Send(ctx, s.discordNotifier.client, s.discordNotifier.webhookURL, discordWebhookPayload{
		Username: "OpenPost billing", AllowedMentions: discordMentions{Parse: []string{}}, Embeds: []discordEmbed{embed},
	})
}

// billingPerson is who a billing message is about.
type billingPerson struct {
	name      string
	email     string
	workspace string
	avatarURL string
}

func (p billingPerson) who() string {
	if name := discordwebhook.PlainText(p.name); name != "" {
		return "**" + name + "**"
	}
	return textutil.FirstNonEmpty(discordwebhook.CodeText(p.email), "Someone")
}

func (s *Service) subscriptionPerson(ctx context.Context, subscription models.BillingSubscription) (billingPerson, error) {
	attempt, err := s.checkoutAttemptForSubscription(ctx, subscription.ProviderSubscriptionID)
	if err != nil {
		return billingPerson{}, err
	}
	person, err := s.loadBillingPerson(ctx, attempt.UserID, textutil.FirstNonEmpty(subscription.WorkspaceID, attempt.WorkspaceID))
	if err != nil || person.email != "" {
		return person, err
	}
	var customer models.BillingCustomer
	err = s.db.NewSelect().Model(&customer).Where("provider = ?", ProviderPaddle).Where("provider_customer_id = ?", subscription.ProviderCustomerID).Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return billingPerson{}, fmt.Errorf("loading Paddle customer for Discord: %w", err)
	}
	person.name, person.email = textutil.FirstNonEmpty(person.name, customer.Name), customer.Email
	return person, nil
}

// customerPerson finds who opened the checkout behind a new Paddle customer,
// whose event names no checkout.
func (s *Service) customerPerson(ctx context.Context, customer models.BillingCustomer) (billingPerson, models.BillingCheckoutAttempt, error) {
	var attempt models.BillingCheckoutAttempt
	err := s.db.NewSelect().Model(&attempt).
		Where("provider = ?", ProviderPaddle).
		Where("user_id IN (SELECT id FROM users WHERE lower(email) = lower(?))", customer.Email).
		OrderExpr("updated_at DESC").Limit(1).Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return billingPerson{}, attempt, fmt.Errorf("loading the latest checkout for Discord: %w", err)
	}
	person, err := s.loadBillingPerson(ctx, attempt.UserID, attempt.WorkspaceID)
	person.name = textutil.FirstNonEmpty(person.name, customer.Name)
	person.email = textutil.FirstNonEmpty(person.email, customer.Email)
	return person, attempt, err
}

func (s *Service) loadBillingPerson(ctx context.Context, userID, workspaceID string) (billingPerson, error) {
	var person billingPerson
	if userID != "" {
		var user models.User
		err := s.db.NewSelect().Model(&user).Where("id = ?", userID).Scan(ctx)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return person, fmt.Errorf("loading user for Discord: %w", err)
		}
		person.name = textutil.FirstNonEmpty(user.DisplayName, user.Username)
		person.email = user.Email
		person.avatarURL = s.publicAvatarURL(user.AvatarURL)
	}
	if workspaceID != "" {
		err := s.db.NewSelect().Model((*models.Workspace)(nil)).Column("name").Where("id = ?", workspaceID).Scan(ctx, &person.workspace)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return person, fmt.Errorf("loading Workspace for Discord: %w", err)
		}
	}
	return person, nil
}

func (s *Service) planLabel(priceID, fallbackPlanID string) string {
	planID, period := s.catalogPlanForPrice(priceID)
	if planID == "" {
		return textutil.FirstNonEmpty(s.paddle.Plans[fallbackPlanID].Name, fallbackPlanID, "unknown plan")
	}
	if period == "annual" {
		period = "yearly"
	}
	return s.paddle.Plans[planID].Name + ", " + period
}

func (s *Service) priceLabel(priceID string) string {
	planID, period := s.catalogPlanForPrice(priceID)
	switch {
	case planID == "":
		return ""
	case period == "annual":
		return fmt.Sprintf("$%d a year", s.paddle.Plans[planID].AnnualPriceUSD)
	default:
		return fmt.Sprintf("$%d a month", s.paddle.Plans[planID].MonthlyPriceUSD)
	}
}

func sentences(parts ...string) string {
	kept := parts[:0]
	for _, part := range parts {
		if part != "" {
			kept = append(kept, part)
		}
	}
	return strings.Join(kept, " ")
}

func ifSet(value, text string) string {
	if value == "" {
		return ""
	}
	return text
}

func (s *Service) publicAvatarURL(rawURL string) string {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return ""
	}
	if parsed.Scheme == "https" && parsed.Hostname() != "" {
		return parsed.String()
	}
	if !strings.HasPrefix(parsed.Path, "/") {
		return ""
	}
	base, err := url.Parse(strings.TrimRight(strings.TrimSpace(s.paddle.AppURL), "/"))
	if err != nil || base.Scheme != "https" || base.Hostname() == "" {
		return ""
	}
	return base.ResolveReference(parsed).String()
}

func pointerString(value *string) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(*value)
}
