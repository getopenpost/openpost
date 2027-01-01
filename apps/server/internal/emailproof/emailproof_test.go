package emailproof_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/sourcetest"
	"github.com/stretchr/testify/require"
)

// reviewedCallers lists every function that may vouch for an address, by proof.
// Add one only when the caller has really seen that evidence.
var reviewedCallers = map[string][]string{
	"ByCode": {
		"internal/services/emailchange/service.go completeInTx",
		"internal/services/emailverification/service.go markVerified",
	},
	"ByOperator": {
		"internal/api/handlers/auth.go registerUserWithPolicy",
		"internal/services/accountprovisioning/service.go Provision",
		"internal/services/proxyauth/middleware.go ensureUser",
	},
	"ByProvider": {
		"internal/services/identity/service.go proveLinkedAddress",
		"internal/services/identity/service.go provisioningProof",
	},
}

// reviewedMigrations define the column, or only ever clear it.
var reviewedMigrations = []string{
	"0001_v7_baseline.sql",
	"0020_converge_v7_schema.sql",
	"0137_unproven_account_emails.sql",
}

const column = "email_verified_at"

var columnCheck = regexp.MustCompile(`(?i)"?` + column + `"?\s+IS\s+(NOT\s+)?NULL\b`)

// mayWrite reports whether text names the column for anything other than asking
// whether an address is verified.
func mayWrite(text string) bool {
	return strings.Contains(strings.ToLower(columnCheck.ReplaceAllString(text, "")), column)
}

// text joins the string literals of an expression, so splitting one hides nothing.
func text(expression ast.Expr) string {
	switch expression := expression.(type) {
	case *ast.BasicLit:
		value, _ := strconv.Unquote(expression.Value)
		return value
	case *ast.BinaryExpr:
		return text(expression.X) + text(expression.Y)
	case *ast.ParenExpr:
		return text(expression.X)
	}
	return ""
}

// selects reports whether a chain of calls starts a SELECT.
func selects(expression ast.Expr) bool {
	for {
		call, ok := expression.(*ast.CallExpr)
		if !ok {
			return false
		}
		method, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return false
		}
		if method.Sel.Name == "NewSelect" {
			return true
		}
		expression = method.X
	}
}

func named(expression ast.Expr, name string) bool {
	if selector, ok := expression.(*ast.SelectorExpr); ok {
		return selector.Sel.Name == name
	}
	identifier, ok := expression.(*ast.Ident)
	return ok && identifier.Name == name
}

// writes returns the places that may mark an address as verified.
func writes(files *token.FileSet, file *ast.File) (found []string) {
	isField := func(expression ast.Expr) bool { return named(expression, "EmailVerifiedAt") }
	columnsRead := map[ast.Node]bool{}
	ast.Inspect(file, func(node ast.Node) bool {
		written := false
		switch node := node.(type) {
		case *ast.AssignStmt:
			written = slices.ContainsFunc(node.Lhs, isField)
		case *ast.KeyValueExpr:
			written = isField(node.Key)
		case *ast.UnaryExpr:
			written = node.Op == token.AND && isField(node.X)
		case *ast.CompositeLit:
			if len(node.Elts) > 0 && named(node.Type, "User") {
				_, keyed := node.Elts[0].(*ast.KeyValueExpr)
				written = !keyed
			}
		case *ast.CallExpr:
			if method, ok := node.Fun.(*ast.SelectorExpr); ok && method.Sel.Name == "Column" && selects(method.X) {
				for _, argument := range node.Args {
					columnsRead[argument] = true
				}
			}
		case *ast.BinaryExpr:
			written = mayWrite(text(node))
		case *ast.BasicLit:
			written = !columnsRead[node] && mayWrite(text(node))
		}
		if written {
			found = append(found, files.Position(node.Pos()).String())
		}
		return true
	})
	return found
}

func TestOnlyProofsVerifyAnAddress(t *testing.T) {
	uses := map[string][]string{}
	sourcetest.EachFile(t, "internal/emailproof", func(name string, files *token.FileSet, file *ast.File) {
		sourcetest.Uses(uses, name, file, "internal/emailproof")
		found := writes(files, file)
		if name == "internal/models/identity.go" {
			require.Len(t, found, 1, "only the account model maps the column")
			return
		}
		require.Empty(t, found, "store a verified address through emailproof.Proof")
	})
	sourcetest.RequireCallers(t, reviewedCallers, uses)
}

func TestMigrationsDoNotVerifyAddresses(t *testing.T) {
	migrations, err := filepath.Glob("../database/schema/*.sql")
	require.NoError(t, err)
	require.Greater(t, len(migrations), 50, "the shipped migrations are checked")
	comment := regexp.MustCompile(`--[^\n]*`)
	found := []string{}
	for _, path := range migrations {
		migration, err := os.ReadFile(path)
		require.NoError(t, err)
		if mayWrite(comment.ReplaceAllString(string(migration), "")) {
			found = append(found, filepath.Base(path))
		}
	}
	require.Equal(t, reviewedMigrations, found, "a migration names %s: add it only after reviewing that it proves nothing by itself", column)
}

// The rules above are only worth something if they recognize the ways to break
// them.
func TestUnprovenVerificationIsRecognized(t *testing.T) {
	parse := func(source string) []string {
		files := token.NewFileSet()
		file, err := parser.ParseFile(files, "sample.go", "package sample\n"+source, parser.SkipObjectResolution)
		require.NoError(t, err)
		return writes(files, file)
	}
	for name, statement := range map[string]string{
		"assignment":        `user.EmailVerifiedAt = now`,
		"literal":           `user = &models.User{EmailVerifiedAt: now}`,
		"unkeyed literal":   `user = models.User{"a", "a@example.com", now}`,
		"pointer":           `fill(&user.EmailVerifiedAt)`,
		"query builder":     `query.Set("email_verified_at = ?", now)`,
		"set column":        `query.SetColumn("email_verified_at", "now()")`,
		"value":             `query.Value("email_verified_at", "now()")`,
		"column of update":  `db.NewUpdate().Model(user).Column("email_verified_at").Exec(ctx)`,
		"map":               `save(map[string]any{"email_verified_at": now})`,
		"split string":      `query.Set("email_verified" + "_at = ?", now)`,
		"statement":         "db.Exec(`UPDATE users SET email_verified_at=now()`)",
		"row assignment":    "db.Exec(`UPDATE users SET (email, email_verified_at) = ('a', now())`)",
		"quoted identifier": "db.Exec(`UPDATE users SET \"email_verified_at\" = now()`)",
		"schema name":       "db.Exec(`INSERT INTO public.users (id, email_verified_at) VALUES ('a', now())`)",
		"write and check":   "db.Exec(`UPDATE users SET email_verified_at = now() WHERE email_verified_at IS NULL`)",
	} {
		require.NotEmpty(t, parse("func write() { "+statement+" }"), name)
	}
	require.Empty(t, parse(`func read() bool {
		query.Where("u.email_verified_at IS NOT NULL")
		db.NewSelect().Model(user).Column("id", "email_verified_at").Scan(ctx)
		return user.EmailVerifiedAt.IsZero()
	}`))

	uses := map[string][]string{}
	for name, source := range map[string]string{
		"alias.go": `import proof "github.com/openpost/backend/internal/emailproof"
			func prove() { proof.ByCode(address, now).Apply(user) }`,
		"value.go": `import "github.com/openpost/backend/internal/emailproof"
			var prove = emailproof.ByCode`,
		"dot.go":   `import . "github.com/openpost/backend/internal/emailproof"`,
		"other.go": `import "example.com/emailproof"; func other() { emailproof.ByCode() }`,
	} {
		file, err := parser.ParseFile(token.NewFileSet(), name, "package sample\n"+source, parser.SkipObjectResolution)
		require.NoError(t, err)
		sourcetest.Uses(uses, name, file, "internal/emailproof")
	}
	slices.Sort(uses["ByCode"])
	require.Equal(t, map[string][]string{".": {"dot.go"}, "ByCode": {"alias.go prove", "value.go package"}}, uses)
}
