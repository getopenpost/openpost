package emailproof_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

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

var sqlWrite = regexp.MustCompile(`(?is)email_verified_at"?\s*=|insert\s+into\s+"?users\b.*email_verified_at`)

// findings returns the unreviewed ways a file marks an address as verified, and
// the callers of each proof.
func findings(t *testing.T, name string, source any) (writes []string, callers map[string][]string) {
	t.Helper()
	files := token.NewFileSet()
	file, err := parser.ParseFile(files, name, source, parser.SkipObjectResolution)
	require.NoError(t, err)
	callers = map[string][]string{}
	isField := func(expression ast.Expr) bool {
		if selector, ok := expression.(*ast.SelectorExpr); ok {
			return selector.Sel.Name == "EmailVerifiedAt"
		}
		identifier, ok := expression.(*ast.Ident)
		return ok && identifier.Name == "EmailVerifiedAt"
	}
	for _, declaration := range file.Decls {
		function := "package"
		if declared, ok := declaration.(*ast.FuncDecl); ok {
			function = declared.Name.Name
		}
		write := func(position token.Pos) { writes = append(writes, files.Position(position).String()) }
		ast.Inspect(declaration, func(node ast.Node) bool {
			switch node := node.(type) {
			case *ast.AssignStmt:
				if slices.ContainsFunc(node.Lhs, isField) {
					write(node.Pos())
				}
			case *ast.KeyValueExpr:
				if isField(node.Key) {
					write(node.Pos())
				}
			case *ast.UnaryExpr:
				if node.Op == token.AND && isField(node.X) {
					write(node.Pos())
				}
			case *ast.BasicLit:
				if node.Kind == token.STRING && sqlWrite.MatchString(node.Value) {
					write(node.Pos())
				}
			case *ast.SelectorExpr:
				if owner, ok := node.X.(*ast.Ident); ok && owner.Name == "emailproof" && strings.HasPrefix(node.Sel.Name, "By") {
					callers[node.Sel.Name] = append(callers[node.Sel.Name], name+" "+function)
				}
			}
			return true
		})
	}
	return writes, callers
}

func TestOnlyProofsVerifyAnAddress(t *testing.T) {
	const root = "../.."
	callers := map[string][]string{}
	for _, tree := range []string{"internal", "cmd"} {
		require.NoError(t, filepath.WalkDir(filepath.Join(root, tree), func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			name, err := filepath.Rel(root, path)
			if err != nil || strings.HasPrefix(name, "internal/emailproof/") {
				return err
			}
			source, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			writes, found := findings(t, filepath.ToSlash(name), source)
			require.Empty(t, writes, "store a verified address through emailproof.Proof")
			for proof, functions := range found {
				callers[proof] = append(callers[proof], functions...)
			}
			return nil
		}))
	}
	for _, functions := range callers {
		slices.Sort(functions)
	}
	require.Equal(t, reviewedCallers, callers)
}

// The rule above is only worth something if it recognizes the ways to break it.
func TestUnprovenVerificationIsRecognized(t *testing.T) {
	for name, statement := range map[string]string{
		"assignment":        `user.EmailVerifiedAt = now`,
		"literal":           `user = &models.User{EmailVerifiedAt: now}`,
		"pointer":           `fill(&user.EmailVerifiedAt)`,
		"query builder":     `query.Set("email_verified_at = ?", now)`,
		"statement":         "db.Exec(`UPDATE users SET email_verified_at=now()`)",
		"insert":            "db.Exec(`INSERT INTO users (id, email_verified_at) VALUES ('a', now())`)",
		"quoted identifier": "db.Exec(`UPDATE users SET \"email_verified_at\" = now()`)",
	} {
		writes, _ := findings(t, "sample.go", "package sample\nfunc write() { "+statement+" }")
		require.NotEmpty(t, writes, name)
	}
	writes, callers := findings(t, "sample.go", `package sample
func read() bool { query.Where("email_verified_at IS NOT NULL"); return user.EmailVerifiedAt.IsZero() }
func prove() { emailproof.ByCode(address, now).Apply(user) }`)
	require.Empty(t, writes)
	require.Equal(t, map[string][]string{"ByCode": {"sample.go prove"}}, callers)
}
