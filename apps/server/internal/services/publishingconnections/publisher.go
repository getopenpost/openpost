package publishingconnections

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"log"
	"time"

	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/uptrace/bun"
)

// NewPublisherResolver binds credentials only to the backend owning the
// account. A missing, revoked or mismatched binding cannot fall back to OAuth.
func NewPublisherResolver(db bun.IDB, enc *crypto.TokenEncryptor, serverKey config.ZernioKey) func(context.Context, models.SocialAccount) (platform.Publisher, error) {
	client := serverKey.Client()
	s := Service{Encryptor: enc, ServerKey: serverKey}
	return func(ctx context.Context, account models.SocialAccount) (platform.Publisher, error) {
		key, err := s.credential(ctx, db, account)
		if err != nil {
			return nil, err
		}
		return client.Publisher(key, account.Platform, account.BackendAccountID, credentialGuard{db, s, account, key}), nil
	}
}

func NewCapabilityResolver(db bun.IDB, enc *crypto.TokenEncryptor, serverKey config.ZernioKey) func(context.Context, models.SocialAccount, platform.AccountCapabilityInput) (platform.AccountCapabilityResult, error) {
	resolve := NewPublisherResolver(db, enc, serverKey)
	return func(ctx context.Context, account models.SocialAccount, input platform.AccountCapabilityInput) (platform.AccountCapabilityResult, error) {
		publisher, err := resolve(ctx, account)
		if err != nil {
			return platform.AccountCapabilityResult{}, err
		}
		provider, ok := publisher.(platform.AccountCapabilityProvider)
		if !ok {
			return platform.AccountCapabilityResult{}, ErrDiscovery
		}
		return provider.ResolveAccountPublishingCapabilities(ctx, "", input)
	}
}

// NewOptionsResolver lists account choices, such as Pinterest boards, through
// the connection that owns the account.
func NewOptionsResolver(db bun.IDB, enc *crypto.TokenEncryptor, serverKey config.ZernioKey) func(context.Context, models.SocialAccount) (platform.DestinationOptionsProvider, error) {
	resolve := NewPublisherResolver(db, enc, serverKey)
	return func(ctx context.Context, account models.SocialAccount) (platform.DestinationOptionsProvider, error) {
		publisher, err := resolve(ctx, account)
		if err != nil {
			return nil, err
		}
		provider, ok := publisher.(platform.DestinationOptionsProvider)
		if !ok {
			return nil, ErrDiscovery
		}
		return provider, nil
	}
}

// NewFeatureResolver reads only validated capability metadata on page loads.
// Workers resolve the workspace secret immediately before each remote call.
func NewFeatureResolver(db bun.IDB, enc *crypto.TokenEncryptor, serverKey config.ZernioKey) platform.FeatureResolver {
	return featureResolver(db, Service{Encryptor: enc, ServerKey: serverKey}, serverKey.Client())
}

func featureResolver(db bun.IDB, s Service, client *zernio.Client) platform.FeatureResolver {
	return func(account models.SocialAccount) platform.ConnectionFeatures {
		state := zernio.AccountState{ProfileID: account.BackendProfileID}
		if account.PublishingBackend != backend || account.BackendAccountID == "" || state.ProfileID == "" || json.Unmarshal([]byte(account.CapabilityState), &state.FeatureAccess) != nil {
			return nil
		}
		return client.Features(account.Platform, account.BackendAccountID, account.AccountID, state, func(ctx context.Context) (string, error) {
			return s.credential(ctx, db, account)
		}, func(ctx context.Context, key string) {
			credentialGuard{db, s, account, key}.Rejected(ctx)
		}).ForAccount()
	}
}

type credentialGuard struct {
	db      bun.IDB
	service Service
	account models.SocialAccount
	key     string
}

func (g credentialGuard) CheckCurrent(ctx context.Context) error {
	current, err := g.service.credential(ctx, g.db, g.account)
	if err != nil {
		return err
	}
	if subtle.ConstantTimeCompare([]byte(current), []byte(g.key)) != 1 {
		return ErrCredential
	}
	return nil
}

func (g credentialGuard) Rejected(ctx context.Context) {
	durable, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := g.service.markRevoked(durable, g.db, g.account, g.key); err != nil {
		log.Printf("Could not record rejected Zernio credential for account %s", g.account.ID)
	}
}
