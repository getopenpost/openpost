package crossposts

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	maxRules        = 25
	maxDestinations = 30
	copiesPerDay    = 50
)

// Tokens returns an access token that is valid now.
type Tokens interface {
	GetValidAccessToken(ctx context.Context, accountID string) (string, error)
}

// Service owns the rules that copy new posts, notices those posts and decides
// what becomes of each. It never writes a publication: Posts does.
type Service struct {
	db            *bun.DB
	adapters      *platform.Registry
	connections   platform.FeatureResolver
	tokens        Tokens
	costs         *usage.Service
	notifications *notifications.Service
	posts         Posts

	now    func() time.Time
	jitter func(time.Duration) time.Duration
	// sweepBudget is how long one sweep starts new work.
	sweepBudget time.Duration
}

type Config struct {
	DB            *bun.DB
	Adapters      *platform.Registry
	Connections   platform.FeatureResolver
	Tokens        Tokens
	Costs         *usage.Service
	Notifications *notifications.Service
	// Now is the clock that decides what is due. It defaults to the present.
	Now func() time.Time
}

func NewService(config Config) *Service {
	if config.Now == nil {
		config.Now = func() time.Time { return time.Now().UTC() }
	}
	return &Service{
		db: config.DB, adapters: config.Adapters, connections: config.Connections, tokens: config.Tokens,
		costs: config.Costs, notifications: config.Notifications,
		now: config.Now, jitter: randomJitter, sweepBudget: 45 * time.Second,
	}
}

// SetPosts connects the owner of publications. It is a separate step because
// that owner is built later.
func (s *Service) SetPosts(posts Posts) { s.posts = posts }

func (s *Service) Settings(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts) (CrosspostSettings, error) {
	settings := CrosspostSettings{Rules: []CrosspostRule{}, Origins: []CrosspostOrigin{}}
	rules, err := s.visibleRules(ctx, workspaceID, actor, "")
	if err != nil {
		return settings, err
	}
	settings.Rules = rules

	var accounts []models.SocialAccount
	if err := s.db.NewSelect().Model(&accounts).
		Where("workspace_id = ? AND is_active", workspaceID).
		Where("?", externalapps.SeesAccount(actor, "id")).
		Order("created_at", "id").Scan(ctx); err != nil {
		return settings, fmt.Errorf("load accounts to watch: %w", err)
	}
	if err := s.loadGrants(ctx, accounts); err != nil {
		return settings, err
	}
	budget, err := s.xBudget(ctx, workspaceID)
	if err != nil {
		return settings, err
	}
	for _, account := range accounts {
		settings.Origins = append(settings.Origins, s.origin(ctx, account, budget))
	}
	return settings, nil
}

func (s *Service) Create(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, input CrosspostRuleInput) (CrosspostRule, error) {
	authority, err := s.authority(ctx, workspaceID, actor, workspaceaccess.LevelAdminister)
	if err != nil {
		return CrosspostRule{}, err
	}
	now := s.now()
	rule := models.CrosspostRule{ID: uuid.NewString(), WorkspaceID: workspaceID, Revision: 1, CreatedAt: now, UpdatedAt: now}
	if err := s.checkInput(ctx, workspaceID, actor, &input); err != nil {
		return CrosspostRule{}, err
	}
	if err := apply(&rule, input, authority, now); err != nil {
		return CrosspostRule{}, err
	}
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		// The workspace row serializes two people who add the last allowed rule.
		if _, err := tx.NewSelect().Table("workspaces").Column("id").Where("id = ?", workspaceID).For("NO KEY UPDATE").Exec(ctx); err != nil {
			return err
		}
		count, err := tx.NewSelect().Model((*models.CrosspostRule)(nil)).Where("workspace_id = ?", workspaceID).Count(ctx)
		if err != nil {
			return err
		}
		if count >= maxRules {
			return &InputError{Message: fmt.Sprintf("A workspace can have %d rules. Delete one first.", maxRules)}
		}
		if _, err := tx.NewInsert().Model(&rule).Exec(ctx); err != nil {
			return err
		}
		if err := saveDestinations(ctx, tx, rule.ID, input.DestinationAccountIDs); err != nil {
			return err
		}
		return s.syncSource(ctx, tx, rule.OriginAccountID)
	})
	if err != nil {
		return CrosspostRule{}, wrap("create crosspost rule", err)
	}
	return s.visibleRule(ctx, workspaceID, actor, rule.ID)
}

func (s *Service) Update(ctx context.Context, workspaceID, ruleID string, expectedRevision int, actor workspaceaccess.ActorFacts, input CrosspostRuleInput) (CrosspostRule, error) {
	authority, err := s.authority(ctx, workspaceID, actor, workspaceaccess.LevelAdminister)
	if err != nil {
		return CrosspostRule{}, err
	}
	if _, err := s.visibleRule(ctx, workspaceID, actor, ruleID); err != nil {
		return CrosspostRule{}, err
	}
	if err := s.checkInput(ctx, workspaceID, actor, &input); err != nil {
		return CrosspostRule{}, err
	}
	now := s.now()
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		rule, err := lockRule(ctx, tx, workspaceID, ruleID)
		if err != nil {
			return err
		}
		if rule.Revision != expectedRevision {
			return ErrStale
		}
		before := rule
		if err := apply(&rule, input, authority, now); err != nil {
			return err
		}
		rule.Revision++
		if err := saveRule(ctx, tx, rule, input.DestinationAccountIDs); err != nil {
			return err
		}
		if before.Enabled && (!rule.Enabled || before.OriginAccountID != rule.OriginAccountID) {
			if err := stopWaiting(ctx, tx, ruleID); err != nil {
				return err
			}
		}
		if before.OriginAccountID != rule.OriginAccountID {
			if err := s.syncSource(ctx, tx, before.OriginAccountID); err != nil {
				return err
			}
		}
		return s.syncSource(ctx, tx, rule.OriginAccountID)
	})
	if err != nil {
		return CrosspostRule{}, wrap("update crosspost rule", err)
	}
	return s.visibleRule(ctx, workspaceID, actor, ruleID)
}

func (s *Service) Delete(ctx context.Context, workspaceID, ruleID string, actor workspaceaccess.ActorFacts) error {
	if _, err := s.visibleRule(ctx, workspaceID, actor, ruleID); err != nil {
		return err
	}
	return wrap("delete crosspost rule", s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		rule, err := lockRule(ctx, tx, workspaceID, ruleID)
		if err != nil {
			return err
		}
		// Without its rule nothing publishes a draft any more.
		if _, err := tx.NewUpdate().Model((*models.CrosspostCopy)(nil)).Set("automatic = FALSE").
			Where("automatic AND item_id IN (SELECT id FROM crosspost_items WHERE rule_id = ?)", ruleID).
			Where(isDraft, models.PublicationStatusDraft, models.PublicationStatusReady).Exec(ctx); err != nil {
			return fmt.Errorf("leave drafts to a person: %w", err)
		}
		if _, err := tx.NewDelete().Model(&rule).WherePK().Exec(ctx); err != nil {
			return err
		}
		return s.syncSource(ctx, tx, rule.OriginAccountID)
	}))
}

// CheckNow makes the watched account due. Time the network asked for still
// passes first.
func (s *Service) CheckNow(ctx context.Context, workspaceID, ruleID string, actor workspaceaccess.ActorFacts) (CrosspostRule, error) {
	rule, err := s.visibleRule(ctx, workspaceID, actor, ruleID)
	if err != nil {
		return CrosspostRule{}, err
	}
	if _, err := s.db.NewUpdate().Model((*models.CrosspostSource)(nil)).
		Set("next_check_at = LEAST(next_check_at, GREATEST(?, COALESCE(not_before, ?)))", s.now(), s.now()).
		Where("social_account_id = ?", rule.OriginAccountID).Exec(ctx); err != nil {
		return CrosspostRule{}, fmt.Errorf("check crosspost source: %w", err)
	}
	return rule, nil
}

// authority checks the person and records what later work relies on.
func (s *Service) authority(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, level workspaceaccess.Level) (workspaceaccess.StoredAuthority, error) {
	decision, err := workspaceaccess.NewAuthorizer(s.db).Authorize(ctx, workspaceID, actor, level)
	if err != nil {
		return workspaceaccess.StoredAuthority{}, err
	}
	if !decision.Allowed {
		return workspaceaccess.StoredAuthority{}, ErrNotFound
	}
	return actor.WorkSnapshot(workspaceID, decision, s.now()), nil
}

func apply(rule *models.CrosspostRule, input CrosspostRuleInput, authority workspaceaccess.StoredAuthority, now time.Time) error {
	starts := input.Enabled && (!rule.Enabled || rule.OriginAccountID != input.OriginAccountID)
	rule.OriginAccountID, rule.Enabled, rule.AskFirst = input.OriginAccountID, input.Enabled, input.AskFirst
	rule.DelayMinutes, rule.OnlyTag, rule.SkipPhrase, rule.UpdatedAt = input.DelayMinutes, input.OnlyTag, input.SkipPhrase, now
	if starts {
		rule.EnabledAt = now
	}
	if input.Enabled {
		// Whoever saves a running rule answers for its copies from then on.
		encoded, err := json.Marshal(authority)
		if err != nil {
			return err
		}
		rule.Authority = string(encoded)
	}
	return nil
}

// checkWritten tidies what was typed and checks what needs no account.
func checkWritten(input *CrosspostRuleInput) error {
	input.OnlyTag = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(input.OnlyTag), "#"))
	input.SkipPhrase = strings.TrimSpace(input.SkipPhrase)
	switch {
	case input.OnlyTag != "" && strings.ContainsFunc(input.OnlyTag, func(r rune) bool { return !tagRune(r) }):
		return &InputError{Message: "Use one hashtag without spaces or punctuation."}
	case strings.EqualFold(input.OnlyTag, noCopyTag):
		return &InputError{Message: "#nocopy always keeps a post from being copied. Choose another hashtag."}
	case !slices.Contains([]int{0, 10, 60}, input.DelayMinutes):
		return &InputError{Message: "Choose no delay, 10 minutes or 1 hour."}
	case len(input.DestinationAccountIDs) == 0:
		return &InputError{Message: "Choose at least one account to copy to."}
	case len(input.DestinationAccountIDs) > maxDestinations:
		return &InputError{Message: fmt.Sprintf("Choose up to %d accounts.", maxDestinations)}
	case slices.Contains(input.DestinationAccountIDs, input.OriginAccountID):
		return &InputError{Message: "An account cannot receive copies of its own posts."}
	}
	return nil
}

func (s *Service) checkInput(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, input *CrosspostRuleInput) error {
	if err := checkWritten(input); err != nil {
		return err
	}
	ids := append([]string{input.OriginAccountID}, input.DestinationAccountIDs...)
	accounts, err := s.loadAccounts(ctx, s.db, ids)
	if err != nil {
		return err
	}
	if err := externalapps.RequireAccounts(ctx, s.db, actor, workspaceID, ids); errors.Is(err, externalapps.ErrAccountNotGranted) {
		return &InputError{Message: "Choose accounts of this workspace."}
	} else if err != nil {
		return err
	}
	origin := accounts[input.OriginAccountID]
	if err := checkAccounts(workspaceID, origin, input.DestinationAccountIDs, accounts); err != nil || !input.Enabled {
		return err
	}
	// Accounts can turn out to be the same later, and the rule can still be
	// turned off then.
	if err := checkIdentities(input.DestinationAccountIDs, accounts); err != nil {
		return err
	}
	budget, err := s.xBudget(ctx, workspaceID)
	if err != nil {
		return err
	}
	switch support := s.origin(ctx, origin, budget); {
	case !support.Available:
		return &InputError{Message: support.Unavailable}
	case support.ReviewRequired && !input.AskFirst:
		return &InputError{Message: support.Note}
	}
	return nil
}

func checkAccounts(workspaceID string, origin models.SocialAccount, destinationIDs []string, accounts map[string]models.SocialAccount) error {
	if origin.WorkspaceID != workspaceID {
		return &InputError{Message: "Choose accounts of this workspace."}
	}
	seen := map[string]bool{}
	for _, id := range destinationIDs {
		account := accounts[id]
		switch {
		case account.WorkspaceID != workspaceID:
			return &InputError{Message: "Choose accounts of this workspace."}
		case seen[id]:
			return &InputError{Message: "Choose each account once."}
		case sameIdentity(origin, account):
			return &InputError{Message: "An account cannot receive copies of its own posts."}
		}
		seen[id] = true
	}
	return nil
}

func checkIdentities(destinationIDs []string, accounts map[string]models.SocialAccount) error {
	seen := map[string]bool{}
	for _, id := range destinationIDs {
		identity := networkIdentity(accounts[id])
		if seen[identity] {
			return &InputError{Message: accountLabel(accounts[id]) + " is connected twice. Choose one of them."}
		}
		seen[identity] = true
	}
	return nil
}

// networkIdentity names an account on its network, whatever connection leads
// there: a direct one, one through another service or one of another
// workspace. Only some networks have servers that each give out their own IDs.
func networkIdentity(account models.SocialAccount) string {
	if account.AccountID == "" {
		return "connection " + account.ID
	}
	server := ""
	if platform.IsInstanceScopedProvider(account.Platform) {
		server = platform.CanonicalServerURL(account.InstanceURL)
	}
	return account.Platform + " " + server + " " + account.AccountID
}

func sameIdentity(a, b models.SocialAccount) bool { return networkIdentity(a) == networkIdentity(b) }

func saveRule(ctx context.Context, tx bun.Tx, rule models.CrosspostRule, destinationIDs []string) error {
	if _, err := tx.NewUpdate().Model(&rule).WherePK().ExcludeColumn("id", "workspace_id", "created_at").Exec(ctx); err != nil {
		return err
	}
	if _, err := tx.NewDelete().Model((*models.CrosspostRuleDestination)(nil)).Where("rule_id = ?", rule.ID).Exec(ctx); err != nil {
		return err
	}
	return saveDestinations(ctx, tx, rule.ID, destinationIDs)
}

func saveDestinations(ctx context.Context, tx bun.Tx, ruleID string, accountIDs []string) error {
	rows := make([]models.CrosspostRuleDestination, len(accountIDs))
	for i, id := range accountIDs {
		rows[i] = models.CrosspostRuleDestination{RuleID: ruleID, SocialAccountID: id, Position: i}
	}
	_, err := tx.NewInsert().Model(&rows).Exec(ctx)
	return err
}

func lockRule(ctx context.Context, tx bun.Tx, workspaceID, ruleID string) (models.CrosspostRule, error) {
	var rule models.CrosspostRule
	err := tx.NewSelect().Model(&rule).Where("id = ? AND workspace_id = ?", ruleID, workspaceID).For("UPDATE").Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return rule, ErrNotFound
	}
	return rule, err
}

const reasonRuleOff = "The rule was turned off before this was copied."

// stopWaiting ends posts a rule noticed but has not copied. Turning the rule
// on again starts with posts made after that.
func stopWaiting(ctx context.Context, tx bun.Tx, ruleID string) error {
	if _, err := tx.NewDelete().Model((*models.CrosspostItem)(nil)).
		Where("rule_id = ? AND state = ?", ruleID, models.CrosspostItemChecking).Exec(ctx); err != nil {
		return err
	}
	_, err := tx.NewUpdate().Model((*models.CrosspostItem)(nil)).
		Set("state = ?, reason = ?, leased_until = NULL", models.CrosspostItemSkipped, reasonRuleOff).
		Where("rule_id = ? AND state = ?", ruleID, models.CrosspostItemWaiting).
		Where("NOT EXISTS (SELECT 1 FROM crosspost_copies AS copy WHERE copy.item_id = crosspost_item.id)").Exec(ctx)
	return err
}

// syncSource watches an account exactly while one of its rules is on. A source
// that starts again forgets its position, so nothing posted meanwhile is read.
func (s *Service) syncSource(ctx context.Context, tx bun.Tx, accountID string) error {
	now := s.now()
	if _, err := tx.NewDelete().Model((*models.CrosspostSource)(nil)).Where("social_account_id = ?", accountID).
		Where("NOT EXISTS (SELECT 1 FROM crosspost_rules AS rule WHERE rule.origin_account_id = ? AND rule.enabled)", accountID).
		Exec(ctx); err != nil {
		return err
	}
	_, err := tx.NewRaw(`INSERT INTO crosspost_sources (social_account_id, workspace_id, since, next_check_at, created_at)
		SELECT account.id, account.workspace_id, ?, ?, ? FROM social_accounts AS account WHERE account.id = ?
			AND EXISTS (SELECT 1 FROM crosspost_rules AS rule WHERE rule.origin_account_id = account.id AND rule.enabled)
		ON CONFLICT (social_account_id) DO NOTHING`, now, now, now, accountID).Exec(ctx)
	return err
}

func (s *Service) visibleRule(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, ruleID string) (CrosspostRule, error) {
	rules, err := s.visibleRules(ctx, workspaceID, actor, ruleID)
	if err != nil {
		return CrosspostRule{}, err
	}
	if len(rules) == 0 {
		return CrosspostRule{}, ErrNotFound
	}
	return rules[0], nil
}

// seesRule is the condition that the actor may use every account of the rule
// whose ID is in column.
func seesRule(actor workspaceaccess.ActorFacts, column string) (string, []any) {
	return `EXISTS (SELECT 1 FROM crosspost_rules AS seen WHERE seen.id = ` + column + ` AND ?)
		AND NOT EXISTS (SELECT 1 FROM crosspost_rule_destinations AS named WHERE named.rule_id = ` + column + ` AND NOT ?)`,
		[]any{externalapps.SeesAccount(actor, "seen.origin_account_id"), externalapps.SeesAccount(actor, "named.social_account_id")}
}

func (s *Service) visibleRules(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, ruleID string) ([]CrosspostRule, error) {
	var rows []models.CrosspostRule
	condition, args := seesRule(actor, "crosspost_rule.id")
	query := s.db.NewSelect().Model(&rows).Where("workspace_id = ?", workspaceID).Where(condition, args...).Order("created_at", "id")
	if ruleID != "" {
		query = query.Where("id = ?", ruleID)
	}
	if err := query.Scan(ctx); err != nil {
		return nil, fmt.Errorf("load crosspost rules: %w", err)
	}
	result := make([]CrosspostRule, 0, len(rows))
	if len(rows) == 0 {
		return result, nil
	}
	ruleIDs, originIDs := make([]string, len(rows)), make([]string, len(rows))
	for i, row := range rows {
		ruleIDs[i], originIDs[i] = row.ID, row.OriginAccountID
	}
	destinations, err := loadDestinations(ctx, s.db, ruleIDs)
	if err != nil {
		return nil, err
	}
	accounts, err := s.loadAccounts(ctx, s.db, originIDs)
	if err != nil {
		return nil, err
	}
	var sources []models.CrosspostSource
	if err := s.db.NewSelect().Model(&sources).Where("social_account_id IN (?)", bun.List(originIDs)).Scan(ctx); err != nil {
		return nil, fmt.Errorf("load crosspost sources: %w", err)
	}
	access := newAccessCheck(s.db)
	for _, row := range rows {
		// A network that stopped telling enough makes every rule of its accounts ask.
		asks := row.AskFirst || s.support(ctx, accounts[row.OriginAccountID]).NeedsReview
		rule := CrosspostRule{
			ID: row.ID, WorkspaceID: row.WorkspaceID, OriginAccountID: row.OriginAccountID,
			DestinationAccountIDs: destinations[row.ID], Enabled: row.Enabled, AskFirst: asks,
			DelayMinutes: row.DelayMinutes, OnlyTag: row.OnlyTag, SkipPhrase: row.SkipPhrase,
			EnabledAt: formatTime(row.EnabledAt), State: "off", Revision: row.Revision,
			CreatedAt: formatTime(row.CreatedAt), UpdatedAt: formatTime(row.UpdatedAt),
		}
		if rule.DestinationAccountIDs == nil {
			rule.DestinationAccountIDs = []string{}
		}
		if row.Enabled {
			index := slices.IndexFunc(sources, func(source models.CrosspostSource) bool { return source.SocialAccountID == row.OriginAccountID })
			var source models.CrosspostSource
			if index >= 0 {
				source = sources[index]
			}
			rule.LastCheckedAt = formatTime(source.LastCheckedAt)
			if rule.State, rule.StateMessage, err = ruleState(ctx, access, row, accounts[row.OriginAccountID], source, rule.DestinationAccountIDs); err != nil {
				return nil, err
			}
		}
		result = append(result, rule)
	}
	return result, nil
}

func ruleState(ctx context.Context, access *accessCheck, rule models.CrosspostRule, origin models.SocialAccount, source models.CrosspostSource, destinations []string) (string, string, error) {
	refusal, err := access.refusal(ctx, rule.Authority)
	switch {
	case err != nil:
		return "", "", err
	case refusal != "":
		return "unavailable", refusal, nil
	case len(destinations) == 0:
		return "unavailable", "Every account it copied to is gone. Choose new ones.", nil
	case !origin.IsActive:
		return models.CrosspostSourceReconnect, reconnectSentence(origin), nil
	case source.State == "":
		return models.CrosspostSourceWatching, "", nil
	}
	return source.State, source.StateMessage, nil
}

// accessCheck asks once per stored authority whether its person may still
// copy posts.
type accessCheck struct {
	authorizer workspaceaccess.Authorizer
	known      map[string]string
}

func newAccessCheck(db bun.IDB) *accessCheck {
	return &accessCheck{authorizer: workspaceaccess.NewAuthorizer(db), known: map[string]string{}}
}

const (
	reasonNoPlan   = "This workspace has no plan. Choose one to copy new posts again."
	reasonNoAccess = "The person who turned this on can no longer manage this workspace. An admin can save the rule to take over."
)

// refusal is empty when copies may be made.
func (c *accessCheck) refusal(ctx context.Context, encoded string) (string, error) {
	if answer, known := c.known[encoded]; known {
		return answer, nil
	}
	authority, err := decodeAuthority(encoded)
	if err != nil {
		return reasonNoAccess, nil
	}
	decision, err := c.authorizer.AuthorizeStored(ctx, authority, workspaceaccess.LevelAdminister)
	if err != nil {
		return "", fmt.Errorf("authorize crosspost rule: %w", err)
	}
	answer := ""
	switch {
	case decision.Allowed:
	case decision.PlanMissing:
		answer = reasonNoPlan
	default:
		answer = reasonNoAccess
	}
	c.known[encoded] = answer
	return answer, nil
}

func decodeAuthority(encoded string) (workspaceaccess.StoredAuthority, error) {
	var authority workspaceaccess.StoredAuthority
	if encoded == "" {
		return authority, errors.New("rule has no recorded person")
	}
	err := json.Unmarshal([]byte(encoded), &authority)
	return authority, err
}

func loadDestinations(ctx context.Context, db bun.IDB, ruleIDs []string) (map[string][]string, error) {
	var rows []models.CrosspostRuleDestination
	if len(ruleIDs) == 0 {
		return nil, nil
	}
	if err := db.NewSelect().Model(&rows).Where("rule_id IN (?)", bun.List(ruleIDs)).Order("rule_id", "position", "social_account_id").Scan(ctx); err != nil {
		return nil, fmt.Errorf("load crosspost destinations: %w", err)
	}
	result := map[string][]string{}
	for _, row := range rows {
		result[row.RuleID] = append(result[row.RuleID], row.SocialAccountID)
	}
	return result, nil
}

// loadAccounts returns connected and disconnected accounts with the
// permissions of their present connection.
func (s *Service) loadAccounts(ctx context.Context, db bun.IDB, ids []string) (map[string]models.SocialAccount, error) {
	var accounts []models.SocialAccount
	if err := db.NewSelect().Model(&accounts).Where("id IN (?)", bun.List(ids)).Scan(ctx); err != nil {
		return nil, fmt.Errorf("load accounts: %w", err)
	}
	if err := s.loadGrants(ctx, accounts); err != nil {
		return nil, err
	}
	result := make(map[string]models.SocialAccount, len(accounts))
	for _, account := range accounts {
		result[account.ID] = account
	}
	return result, nil
}

// loadGrants replaces the old permission copy on each account with that of its
// connection, and with none when the connection ended.
func (s *Service) loadGrants(ctx context.Context, accounts []models.SocialAccount) error {
	var ids []string
	for _, account := range accounts {
		if account.OAuthGrantID != "" {
			ids = append(ids, account.OAuthGrantID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var grants []models.OAuthGrant
	if err := s.db.NewSelect().Model(&grants).Column("id", "workspace_id", "granted_scopes", "revoked_at").Where("id IN (?)", bun.List(ids)).Scan(ctx); err != nil {
		return fmt.Errorf("load account permissions: %w", err)
	}
	for i := range accounts {
		if accounts[i].OAuthGrantID == "" {
			continue
		}
		accounts[i].GrantedScopes = ""
		for _, grant := range grants {
			if grant.ID == accounts[i].OAuthGrantID && grant.WorkspaceID == accounts[i].WorkspaceID && grant.RevokedAt.IsZero() {
				accounts[i].GrantedScopes = grant.GrantedScopes
			}
		}
	}
	return nil
}

func formatTime(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.UTC().Format(time.RFC3339)
}

func wrap(action string, err error) error {
	var input *InputError
	if err == nil || errors.Is(err, ErrNotFound) || errors.Is(err, ErrStale) || errors.As(err, &input) {
		return err
	}
	return fmt.Errorf("%s: %w", action, err)
}

func tagRune(r rune) bool {
	return r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r)
}
