package secondfactor_test

import (
	"go/ast"
	"go/token"
	"testing"
	"time"

	"github.com/openpost/backend/internal/secondfactor"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/sourcetest"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// reviewedSignIns lists every function that may settle the second factor. A new
// one has to ask for it, or belong to the sign-ins where OpenPost does not.
var reviewedSignIns = map[string][]string{
	"Ask": {"internal/api/handlers/auth.go finishSignIn"},
	"ByChallenge": {
		"internal/api/handlers/auth.go FinishPasskeyLogin",
		"internal/api/handlers/auth.go VerifyRecoveryCodeLogin",
		"internal/api/handlers/auth.go VerifyTOTPLogin",
	},
	"ByIdentityProvider": {"internal/api/handlers/oidc.go completeLoginCallback"},
	"ByTrustedProxy":     {"internal/services/proxyauth/middleware.go handle"},
	"ByAdministrator":    {"internal/api/handlers/instance_admin.go consumeImpersonationLink"},
}

func TestOnlyReviewedSignInsSettleTheSecondFactor(t *testing.T) {
	uses := map[string][]string{}
	sourcetest.EachFile(t, "internal/secondfactor", func(name string, _ *token.FileSet, file *ast.File) {
		sourcetest.Uses(uses, name, file, "internal/secondfactor")
	})
	sourcetest.RequireCallers(t, reviewedSignIns, uses)
}

// Go lets any package write an empty Answer, so sessions and tokens refuse it.
func TestNoSessionWithoutAnAnswer(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	_, err := sessions.NewService(db).CreateSession(t.Context(), secondfactor.Answer{}, sessions.CreateInput{ExpiresAt: time.Now().Add(time.Hour)})
	require.ErrorIs(t, err, secondfactor.ErrUnanswered)
	_, err = auth.NewService("secret").GenerateToken(secondfactor.Answer{}, "person@example.com")
	require.ErrorIs(t, err, secondfactor.ErrUnanswered)
}
