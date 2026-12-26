package providerreadiness

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/models"
)

// readCache memoizes readiness ledger facts for one request. Facts that do not
// depend on the account (approval reviews, local certification, runtime
// controls for one subject) are read once even when several destinations and
// both operations are evaluated.
type readCache struct {
	now time.Time

	mu             sync.Mutex
	approvals      map[string]*approvalCacheEntry
	controls       map[string]*controlCacheEntry
	certifications map[string]*certificationCacheEntry
	authorizations map[string]*authorizationCacheEntry

	approvalsBulkOnce sync.Once
	approvalsBulk     map[string]*ApprovalReview
	approvalsBulkErr  error

	controlsBulkOnce sync.Once
	controlsBulk     map[string][]models.ProviderRuntimeControlEvent
	controlsBulkErr  error

	certificationsBulkOnce sync.Once
	certificationsBulk     map[string]certificationBatchEntry
	certificationsBulkErr  error
}

type approvalCacheEntry struct {
	once  sync.Once
	value *ApprovalReview
	err   error
}

type controlCacheEntry struct {
	once  sync.Once
	value RuntimeControl
	err   error
}

type certificationCacheEntry struct {
	once  sync.Once
	value *CertificationEvidence
	err   error
}

type authorizationCacheEntry struct {
	once  sync.Once
	value AuthorizationEvidence
	err   error
}

func newReadCache(now time.Time) *readCache {
	return &readCache{
		now:            now,
		approvals:      map[string]*approvalCacheEntry{},
		controls:       map[string]*controlCacheEntry{},
		certifications: map[string]*certificationCacheEntry{},
		authorizations: map[string]*authorizationCacheEntry{},
	}
}

func (c *readCache) approvalEntry(key string) *approvalCacheEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	if entry, ok := c.approvals[key]; ok {
		return entry
	}
	entry := &approvalCacheEntry{}
	c.approvals[key] = entry
	return entry
}

func (c *readCache) controlEntry(key string) *controlCacheEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	if entry, ok := c.controls[key]; ok {
		return entry
	}
	entry := &controlCacheEntry{}
	c.controls[key] = entry
	return entry
}

func (c *readCache) certificationEntry(key string) *certificationCacheEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	if entry, ok := c.certifications[key]; ok {
		return entry
	}
	entry := &certificationCacheEntry{}
	c.certifications[key] = entry
	return entry
}

func (c *readCache) authorizationEntry(key string) *authorizationCacheEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	if entry, ok := c.authorizations[key]; ok {
		return entry
	}
	entry := &authorizationCacheEntry{}
	c.authorizations[key] = entry
	return entry
}

// RequestScoped returns a copy that memoizes readiness facts until the caller
// discards it. Use it for one read-only request; never for scheduling or
// publishing, which must observe ledger changes made before their transaction.
func (s *Service) RequestScoped() *Service {
	if s == nil {
		return nil
	}
	clone := *s
	clone.cache = newReadCache(s.currentTime())
	return &clone
}

// PreloadAccountAuthorizations reads the OAuth grants of these accounts at once
// for a RequestScoped copy. An account it misses is read when it is needed.
func (s *Service) PreloadAccountAuthorizations(ctx context.Context, accounts []models.SocialAccount) {
	if s == nil || s.cache == nil || len(accounts) == 0 {
		return
	}
	batch, ok := s.authorizations.(batchAuthorizationSource)
	if !ok {
		return
	}
	loaded, err := batch.OAuthAuthorizations(ctx, accounts, s.decisionTime())
	if err != nil {
		return
	}
	s.cache.mu.Lock()
	defer s.cache.mu.Unlock()
	for accountID, evidence := range loaded {
		if _, exists := s.cache.authorizations[accountID]; exists {
			continue
		}
		entry := &authorizationCacheEntry{value: evidence}
		entry.once.Do(func() {})
		s.cache.authorizations[accountID] = entry
	}
}

func (s *Service) decisionTime() time.Time {
	if s == nil {
		return time.Now()
	}
	if s.cache != nil {
		return s.cache.now
	}
	return s.currentTime()
}

func (s *Service) approvalFor(ctx context.Context, subject Subject) (*ApprovalReview, error) {
	if s.cache == nil {
		return s.ledger.LatestApprovalReview(ctx, subject)
	}
	if batch, ok := s.ledger.(batchLedger); ok {
		s.cache.approvalsBulkOnce.Do(func() {
			s.cache.approvalsBulk, s.cache.approvalsBulkErr = batch.allLatestApprovalReviews(ctx)
		})
		if s.cache.approvalsBulkErr != nil {
			return nil, s.cache.approvalsBulkErr
		}
		if review, found := s.cache.approvalsBulk[approvalCacheKey(subject)]; found {
			return review, nil
		}
		return nil, ErrLedgerFactNotFound
	}
	entry := s.cache.approvalEntry(approvalCacheKey(subject))
	entry.once.Do(func() {
		entry.value, entry.err = s.ledger.LatestApprovalReview(ctx, subject)
	})
	return entry.value, entry.err
}

func (s *Service) controlFor(ctx context.Context, subject Subject, now time.Time) (RuntimeControl, error) {
	if s.cache == nil {
		return s.ledger.EffectiveRuntimeControl(ctx, subject, now)
	}
	if batch, ok := s.ledger.(batchLedger); ok {
		s.cache.controlsBulkOnce.Do(func() {
			s.cache.controlsBulk, s.cache.controlsBulkErr = batch.allActiveRuntimeControls(ctx, s.cache.now)
		})
		if s.cache.controlsBulkErr != nil {
			return RuntimeControl{}, s.cache.controlsBulkErr
		}
		providerRows := s.cache.controlsBulk[subject.Provider]
		if len(providerRows) == 0 {
			return RuntimeControl{}, ErrLedgerFactNotFound
		}
		matched := make([]models.ProviderRuntimeControlEvent, 0, len(providerRows))
		for _, row := range providerRows {
			if runtimeControlMatchesSubject(row, subject) {
				matched = append(matched, row)
			}
		}
		return reduceRuntimeControlEvents(matched)
	}
	entry := s.cache.controlEntry(subjectCacheKey("control", subject))
	entry.once.Do(func() {
		entry.value, entry.err = s.ledger.EffectiveRuntimeControl(ctx, subject, now)
	})
	return entry.value, entry.err
}

func (s *Service) certificationFor(
	ctx context.Context,
	subject Subject,
	kind EvidenceKind,
	accountReferenceHash string,
) (*CertificationEvidence, error) {
	if s.cache == nil {
		return s.ledger.LatestCertification(ctx, subject, kind, accountReferenceHash)
	}
	if batch, ok := s.ledger.(batchLedger); ok {
		if kind == EvidenceKindLive && !digestPattern.MatchString(accountReferenceHash) {
			return nil, errors.New("live provider certification account reference is invalid")
		}
		s.cache.certificationsBulkOnce.Do(func() {
			s.cache.certificationsBulk, s.cache.certificationsBulkErr = batch.allLatestCertifications(ctx)
		})
		if s.cache.certificationsBulkErr != nil {
			return nil, s.cache.certificationsBulkErr
		}
		accountRef := ""
		if kind == EvidenceKindLive {
			accountRef = accountReferenceHash
		}
		key := subjectCacheKey(string(kind), subject) + "\x1f" + accountRef
		if entry, found := s.cache.certificationsBulk[key]; found {
			return entry.value, entry.err
		}
		return nil, ErrLedgerFactNotFound
	}
	key := subjectCacheKey(string(kind), subject) + "\x1f" + accountReferenceHash
	entry := s.cache.certificationEntry(key)
	entry.once.Do(func() {
		entry.value, entry.err = s.ledger.LatestCertification(ctx, subject, kind, accountReferenceHash)
	})
	return entry.value, entry.err
}

func (s *Service) authorizationForAccount(
	ctx context.Context,
	account models.SocialAccount,
	now time.Time,
) (AuthorizationEvidence, error) {
	if s.cache == nil {
		return s.authorizations.AuthorizationForAccount(ctx, account, now)
	}
	entry := s.cache.authorizationEntry(account.ID)
	entry.once.Do(func() {
		entry.value, entry.err = s.authorizations.AuthorizationForAccount(ctx, account, now)
	})
	return entry.value, entry.err
}

func approvalCacheKey(subject Subject) string {
	parts := []string{
		"approval",
		subject.Provider,
		subject.AppFingerprint,
		string(subject.ProviderEnvironment),
		subject.InstanceFingerprint,
	}
	return strings.Join(parts, "\x1f")
}

func subjectCacheKey(kind string, subject Subject) string {
	parts := []string{
		kind,
		subject.Provider,
		subject.AppFingerprint,
		string(subject.DeploymentEnvironment),
		string(subject.ProviderEnvironment),
		subject.InstanceFingerprint,
		subject.AccountKind,
		subject.OutputProfile,
		string(subject.Operation),
		subject.PolicyMode,
	}
	return strings.Join(parts, "\x1f")
}
