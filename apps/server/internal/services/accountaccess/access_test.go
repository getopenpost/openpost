package accountaccess_test

import (
	"context"
	"go/ast"
	"go/token"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/accountaccess"
	"github.com/openpost/backend/internal/sourcetest"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

var passwordAssignment = regexp.MustCompile(`(?i)\bpassword_hash"?\s*=`)

// passwordWriters lists the places in a file that change a stored password:
// SQL text that assigns the column, and update queries that name it.
func passwordWriters(files *token.FileSet, file *ast.File) []string {
	var writers []string
	namesColumn := func(node ast.Node) bool {
		found := false
		ast.Inspect(node, func(child ast.Node) bool {
			literal, ok := child.(*ast.BasicLit)
			found = found || ok && strings.Contains(literal.Value, "password_hash")
			return !found
		})
		return found
	}
	updates := func(call *ast.CallExpr) bool {
		for {
			method, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return false
			}
			if method.Sel.Name == "NewUpdate" {
				return true
			}
			if call, ok = method.X.(*ast.CallExpr); !ok {
				return false
			}
		}
	}
	ast.Inspect(file, func(node ast.Node) bool {
		switch node := node.(type) {
		case *ast.BasicLit:
			if passwordAssignment.MatchString(node.Value) {
				writers = append(writers, files.Position(node.Pos()).String())
			}
		case *ast.CallExpr:
			if method, ok := node.Fun.(*ast.SelectorExpr); ok && method.Sel.Name == "Column" && updates(node) && namesColumn(node) {
				writers = append(writers, files.Position(node.Pos()).String())
			}
		}
		return true
	})
	return writers
}

// A password that changes anywhere else would leave every other way into the
// account open.
func TestOnlySetPasswordChangesAStoredPassword(t *testing.T) {
	t.Parallel()
	var elsewhere, owned []string
	sourcetest.EachFile(t, "internal/services/accountaccess", func(_ string, files *token.FileSet, file *ast.File) {
		elsewhere = append(elsewhere, passwordWriters(files, file)...)
	})
	require.Empty(t, elsewhere, "change a password with accountaccess.SetPassword")
	sourcetest.EachFile(t, "no package", func(_ string, files *token.FileSet, file *ast.File) {
		owned = append(owned, passwordWriters(files, file)...)
	})
	require.Len(t, owned, 1, "the check must see the one place that does")
}

// Someone who changes their password without ending their apps keeps what
// already works. Access that was approved but never picked up goes, because
// nobody would notice it arriving later.
func TestKeepingAppsStillEndsWhatNobodyPickedUp(t *testing.T) {
	t.Parallel()
	// NoFK: the apps are not registered, which ending them does not read.
	db := testdb.NewNoFK(t)
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "user-1", Email: "person@example.com", PasswordHash: "old"},
		&[]models.UserSession{
			{ID: "here", UserID: "user-1", ExpiresAt: now.Add(time.Hour)},
			{ID: "elsewhere", UserID: "user-1", ExpiresAt: now.Add(time.Hour)},
			{ID: "expired", UserID: "user-1", ExpiresAt: now.Add(-time.Hour)},
		},
		&[]models.APIToken{
			{ID: "never", UserID: "user-1", Name: "Never expires", TokenHash: "never", TokenPrefix: "op", Scope: "api:read"},
			{ID: "lapsed", UserID: "user-1", Name: "Lapsed", TokenHash: "lapsed", TokenPrefix: "op", Scope: "api:read", ExpiresAt: now.Add(-time.Hour)},
		},
		&[]models.ExternalAppInstallation{
			{ID: "in-use", ApplicationID: "app-1", SponsorUserID: "user-1", Scopes: "workspace:read", TokenFamilyID: "one"},
			{ID: "waiting", ApplicationID: "app-2", SponsorUserID: "user-1", Scopes: "workspace:read", TokenFamilyID: "two"},
		},
		&[]models.ExternalOAuthCode{
			{ID: "used", CodeHash: "used", InstallationID: "in-use", ExpiresAt: now.Add(time.Hour), ConsumedAt: now},
			{ID: "unused", CodeHash: "unused", InstallationID: "waiting", ExpiresAt: now.Add(time.Hour)},
		},
		&models.ExternalRefreshToken{ID: "live", TokenHash: "live", TokenPrefix: "op", InstallationID: "in-use", FamilyID: "one", ExpiresAt: now.Add(time.Hour)},
		&[]models.AuthChallenge{
			{ID: "signing-in", UserID: "user-1", Type: "login_mfa", ExpiresAt: now.Add(time.Hour)},
			{ID: "adding-totp", UserID: "user-1", Type: "totp_setup", ExpiresAt: now.Add(time.Hour)},
		},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	change := func(hash string, keep accountaccess.Keep) (ended accountaccess.Ended) {
		require.NoError(t, db.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) (err error) {
			ended, err = accountaccess.SetPassword(ctx, tx, "user-1", hash, keep, now)
			return err
		}))
		return ended
	}
	left := func(table string) (ids []string) {
		require.NoError(t, db.NewRaw("SELECT id FROM ? WHERE revoked_at IS NULL ORDER BY id", bun.Ident(table)).Scan(t.Context(), &ids))
		return ids
	}

	require.Equal(t, accountaccess.Ended{Sessions: 1}, change("new", accountaccess.Keep{SessionID: "here", Apps: true}), "an app that never collected its access had none to lose")
	require.Equal(t, []string{"here"}, left("user_sessions"))
	require.Equal(t, []string{"in-use"}, left("external_app_installations"))
	require.Equal(t, []string{"lapsed", "never"}, left("api_tokens"))
	var challenges []string
	require.NoError(t, db.NewRaw("SELECT id FROM auth_challenges").Scan(t.Context(), &challenges))
	require.Equal(t, []string{"adding-totp"}, challenges)
	tokens, apps, err := accountaccess.InUse(t.Context(), db, "user-1")
	require.NoError(t, err)
	require.Equal(t, []int{1, 1}, []int{tokens, apps})

	require.Equal(t, accountaccess.Ended{Sessions: 1, Tokens: 1, Apps: 1}, change("newer", accountaccess.Keep{}))
	require.Empty(t, left("user_sessions"))
	require.Empty(t, left("external_app_installations"))
	require.Empty(t, left("api_tokens"))
	var hash string
	require.NoError(t, db.NewRaw("SELECT password_hash FROM users WHERE id = 'user-1'").Scan(t.Context(), &hash))
	require.Equal(t, "newer", hash)
}
