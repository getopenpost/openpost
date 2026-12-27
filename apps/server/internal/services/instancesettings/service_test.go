package instancesettings

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestLegacyWorkflowDecisionModelAliasSurvivesUpgradeAndRetiresOnSave(t *testing.T) {
	db := testdb.New(t)
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.User{
		ID:           "admin-1",
		Email:        "admin@example.com",
		PasswordHash: "hash",
		CreatedAt:    now,
	}).Exec(t.Context())
	require.NoError(t, err)

	encryptor := servicecrypto.NewTokenEncryptor("settings-test-key")
	fallback := config.Load()
	svc := NewService(db, encryptor, fallback)

	// Simulate an upgraded database containing a legacy OPENPOST_WORKFLOW_DECISION_MODEL override.
	legacyEncrypted, err := svc.encrypt("typesafe/jev-1.14")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.InstanceSetting{
		Key:            "OPENPOST_WORKFLOW_DECISION_MODEL",
		ValueEncrypted: legacyEncrypted,
		UpdatedByID:    "admin-1",
		CreatedAt:      now,
		UpdatedAt:      now,
	}).Exec(t.Context())
	require.NoError(t, err)

	// ApplyStored populates both canonical and legacy fields.
	applied := *fallback
	require.NoError(t, svc.ApplyStored(t.Context(), &applied))
	require.Equal(t, "typesafe/jev-1.14", applied.EffectiveDecisionModel())
	require.Equal(t, "typesafe/jev-1.14", applied.WorkflowDecisionModel)

	// List surfaces the legacy override under the canonical OPENPOST_DECISION_MODEL setting.
	states, err := svc.List(t.Context())
	require.NoError(t, err)
	var decisionState *State
	for i := range states {
		if states[i].Definition.Key == "OPENPOST_DECISION_MODEL" {
			decisionState = &states[i]
			break
		}
	}
	require.NotNil(t, decisionState)
	require.Equal(t, "database", decisionState.Source)
	require.True(t, decisionState.DatabaseOverride)
	require.Equal(t, "typesafe/jev-1.14", decisionState.Value)

	// Saving OPENPOST_DECISION_MODEL retires the legacy row and takes precedence.
	nextModel := "typesafe/jev-1.15"
	pending, err := svc.Save(t.Context(), "admin-1", []Update{{Key: "OPENPOST_DECISION_MODEL", Value: &nextModel}})
	require.NoError(t, err)
	require.True(t, pending)

	legacyCount, err := db.NewSelect().Model((*models.InstanceSetting)(nil)).Where("key = ?", "OPENPOST_WORKFLOW_DECISION_MODEL").Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, legacyCount)

	reapplied := *fallback
	require.NoError(t, svc.ApplyStored(t.Context(), &reapplied))
	require.Equal(t, "typesafe/jev-1.15", reapplied.EffectiveDecisionModel())
}

func TestZernioInstanceSettingsAreWriteOnlyAndValidatedTogether(t *testing.T) {
	const key = "OPENPOST_ZERNIO_INSTANCE_API_KEY"
	const networks = "OPENPOST_ZERNIO_INSTANCE_PLATFORMS"
	t.Setenv("OPENPOST_EDITION", config.EditionSelfHost)
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{ID: "admin", Email: "admin@example.com", PasswordHash: "hash"}).Exec(ctx)
	require.NoError(t, err)
	fallback := config.Load()
	svc := NewService(db, servicecrypto.NewTokenEncryptor("settings-test-key"), fallback)
	_, err = svc.Save(ctx, "admin", []Update{{Key: networks, Value: new("instagram")}})
	require.ErrorContains(t, err, key)
	secret := "instance-key"
	pending, err := svc.Save(ctx, "admin", []Update{{Key: key, Value: &secret}, {Key: networks, Value: new("instagram, tiktok,instagram")}})
	require.NoError(t, err)
	require.True(t, pending)
	states, err := svc.List(ctx)
	require.NoError(t, err)
	var found int
	for _, state := range states {
		switch state.Definition.Key {
		case key:
			found++
			require.Empty(t, state.Value)
			require.True(t, state.SecretConfigured)
		case networks:
			found++
			require.Equal(t, "instagram, tiktok", state.Value)
		}
	}
	require.Equal(t, 2, found)
	_, err = svc.Save(ctx, "admin", []Update{{Key: networks, Value: new("instagram,unknown")}})
	require.ErrorContains(t, err, networks)
	_, err = svc.Save(ctx, "admin", []Update{{Key: key, Unset: true}})
	require.ErrorContains(t, err, key)
	applied := *fallback
	require.NoError(t, svc.ApplyStored(ctx, &applied))
	value, err := applied.ManagedValue(key)
	require.NoError(t, err)
	require.Equal(t, secret, value)
	list, err := applied.ManagedValue(networks)
	require.NoError(t, err)
	require.Equal(t, "instagram, tiktok", list)
	_, err = svc.Save(ctx, "admin", []Update{{Key: networks, Value: new("")}})
	require.NoError(t, err)
}

func TestSelfHostPreservesDormantBillingOverrides(t *testing.T) {
	t.Setenv("OPENPOST_EDITION", config.EditionSelfHost)
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{ID: "admin", Email: "admin@example.com", PasswordHash: "hash"}).Exec(ctx)
	require.NoError(t, err)
	cfg := config.Load()
	encryptor := servicecrypto.NewTokenEncryptor("settings-test-key")
	local := NewService(db, encryptor, cfg)
	const key = "OPENPOST_PADDLE_API_KEY"
	encrypted, err := local.encrypt("stored-cloud-key")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.InstanceSetting{Key: key, ValueEncrypted: encrypted, UpdatedByID: "admin"}).Exec(ctx)
	require.NoError(t, err)
	applied := *cfg
	require.NoError(t, local.ApplyStored(ctx, &applied))
	require.Equal(t, cfg.PaddleAPIKey, applied.PaddleAPIKey)
	_, err = local.Save(ctx, "admin", []Update{
		{Key: "OPENPOST_UPDATE_CHECK_ENABLED", Value: new("false")},
		{Key: key, Unset: true},
	})
	require.ErrorAs(t, err, &ValidationError{})
	count, err := db.NewSelect().Model((*models.InstanceSetting)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Equal(t, int64(1), count)
	cloud := *cfg
	cloud.Edition = config.EditionCloud
	require.NoError(t, NewService(db, encryptor, &cloud).ApplyStored(ctx, &cloud))
	require.Equal(t, "stored-cloud-key", cloud.PaddleAPIKey)
}
