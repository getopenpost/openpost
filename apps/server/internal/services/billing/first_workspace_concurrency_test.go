package billing

import (
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestConfirmFirstWorkspaceConcurrentKeysPostgres(t *testing.T) {
	db := testdb.New(t)
	db.SetMaxOpenConns(24)
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.com", PasswordHash: "hash"}).Exec(t.Context())
	require.NoError(t, err)
	assertConcurrentFirstWorkspaceConfirmation(t, db)
}

func assertConcurrentFirstWorkspaceConfirmation(t *testing.T, db *bun.DB) {
	t.Helper()
	service := NewService(db, "", PaddleConfig{
		Environment: "sandbox",
		ClientToken: "test_client_token",
		AppURL:      "https://app.openpost.test",
		ReturnURL:   "https://app.openpost.test/checkout?status=success",
		Plans: map[string]PlanConfig{
			"founder": {PaddlePriceIDs: PaddlePriceIDs{Monthly: "pri_founder_month", Annual: "pri_founder_year"}},
		},
	})
	choice := PurchaseChoice{PlanID: "founder", BillingPeriod: "monthly"}
	const attempts = 16
	start := make(chan struct{})
	results := make(chan error, attempts)
	var wg sync.WaitGroup
	for index := range attempts {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, err := service.ConfirmFirstWorkspace(t.Context(), ConfirmFirstWorkspaceInput{
				UserID: "user-1", CustomerEmail: "user@example.com", WorkspaceName: "First Workspace",
				ConfirmationKey: fmt.Sprintf("confirmation-%d", index), Choice: choice,
			})
			results <- err
		}()
	}
	close(start)
	wg.Wait()
	close(results)

	successes := 0
	for err := range results {
		if err == nil {
			successes++
			continue
		}
		require.True(t, errors.Is(err, ErrFirstWorkspaceExists) || errors.Is(err, ErrOrganizationMemberExists), "unexpected confirmation error: %v", err)
	}
	require.Equal(t, 1, successes)
	var workspaceCount, attemptCount int
	require.NoError(t, db.NewSelect().ColumnExpr("COUNT(*)").TableExpr("workspaces").Scan(t.Context(), &workspaceCount))
	require.NoError(t, db.NewSelect().ColumnExpr("COUNT(*)").TableExpr("billing_checkout_attempts").Scan(t.Context(), &attemptCount))
	require.Equal(t, 1, workspaceCount)
	require.Equal(t, 1, attemptCount)
}
