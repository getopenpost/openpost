package publishingconnections

import (
	"context"
	"crypto/subtle"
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
	client := zernio.New()
	s := Service{Encryptor: enc, ServerKey: serverKey}
	return func(ctx context.Context, account models.SocialAccount) (platform.Publisher, error) {
		key, err := s.credential(ctx, db, account)
		if err != nil {
			return nil, err
		}
		return client.Publisher(key, account.Platform, account.BackendAccountID, credentialGuard{db, s, account, key}), nil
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
	if err != nil || subtle.ConstantTimeCompare([]byte(current), []byte(g.key)) != 1 {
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
