package handlers

import (
	"go/ast"
	"go/parser"
	"go/token"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// accountSQL lists the functions here that name the accounts table in SQL and
// why what they read cannot tell an application about an account.
var accountSQL = map[string]string{
	"instance_admin.go:listUsers":                              "Instance administration refuses application credentials.",
	"jobs.go:getWorkspaceScopedJob":                            "Finds the workspace of a job the caller was already allowed to see.",
	"owner_customers.go:customer":                              "The owner console refuses application credentials.",
	"owner_overview.go:package":                                "The owner console refuses application credentials.",
	"publications_list_loader.go:attachOriginals":              "Names the original of a copied post only when the application was given that account.",
	"publications_validation.go:refreshPublicationPublicMedia": "Refreshes the media of a post the caller was already allowed to check.",
	"social_sets.go:loadSocialSetResponses":                    "Social Sets are not offered to applications.",
}

// A handler that loads an account straight from the table can forget who asks.
// requestAccounts is the one way in; the services take the actor themselves.
func TestHandlersReadAccountsThroughOneDoor(t *testing.T) {
	t.Parallel()
	paths, err := filepath.Glob("*.go")
	require.NoError(t, err)
	files := token.NewFileSet()
	doors, named := 0, map[string]bool{}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
		require.NoError(t, err)
		for _, declaration := range file.Decls {
			name := "package"
			if function, ok := declaration.(*ast.FuncDecl); ok {
				name = function.Name.Name
			}
			reads, sql := accountReads(declaration)
			for _, pos := range reads {
				t.Errorf("%s reads social accounts without the actor. Use requestAccounts", files.Position(pos))
			}
			if sql {
				named[path+":"+name] = true
			}
			if name == "requestAccounts" {
				doors++
			}
		}
	}
	require.Equal(t, 1, doors)
	require.Equal(t, slices.Sorted(maps.Keys(accountSQL)), slices.Sorted(maps.Keys(named)),
		"SQL that names social_accounts needs an entry in accountSQL that says why it is safe")
}

// The rule has to recognize the shapes a new handler would use.
func TestAccountReadsAreRecognized(t *testing.T) {
	t.Parallel()
	for source, want := range map[string]bool{
		`var account models.SocialAccount; db.NewSelect().Model(&account).Where("id = ?", id)`:         true,
		`var rows []models.SocialAccount; db.NewSelect().Distinct().Model(&rows)`:                      true,
		`rows := []models.SocialAccount{}; db.NewSelect().Model(&rows)`:                                true,
		`rows := make([]*models.SocialAccount, 0); db.NewSelect().Model(&rows)`:                        true,
		`account := new(models.SocialAccount); db.NewSelect().Model(account)`:                          true,
		`db.NewSelect().Model((*models.SocialAccount)(nil)).Count(ctx)`:                                true,
		`var account models.SocialAccount; requestAccounts(ctx, db, &account).Where("id = ?", id)`:     false,
		`var account models.SocialAccount; db.NewUpdate().Model(&account).WherePK()`:                   false,
		`var account models.SocialAccount; var post models.Publication; db.NewSelect().Model(&post)`:   false,
		`db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("is_active = ?", false).Where("id=1")`: false,
	} {
		file, err := parser.ParseFile(token.NewFileSet(), "", "package p\nfunc f() {"+source+"}", parser.SkipObjectResolution)
		require.NoError(t, err)
		reads, _ := accountReads(file.Decls[0])
		require.Equal(t, want, len(reads) > 0, source)
	}
}

var accountTable = regexp.MustCompile(`(?i)\b(FROM|JOIN)\s+social_accounts\b|^"social_accounts( AS |")`)

// accountReads finds the selects in a declaration whose model is a social
// account and reports whether its SQL names the table.
func accountReads(declaration ast.Node) (reads []token.Pos, sql bool) {
	accounts := map[string]bool{}
	declare := func(names []*ast.Ident, kind ast.Expr) {
		if kind == nil || !namesAccountType(kind) {
			return
		}
		for _, name := range names {
			accounts[name.Name] = true
		}
	}
	ast.Inspect(declaration, func(node ast.Node) bool {
		switch n := node.(type) {
		case *ast.Field:
			declare(n.Names, n.Type)
		case *ast.ValueSpec:
			declare(n.Names, n.Type)
		case *ast.AssignStmt:
			if n.Tok != token.DEFINE || len(n.Lhs) != len(n.Rhs) {
				return true
			}
			for i, value := range n.Rhs {
				if name, ok := n.Lhs[i].(*ast.Ident); ok {
					declare([]*ast.Ident{name}, constructedType(value))
				}
			}
		case *ast.BasicLit:
			sql = sql || n.Kind == token.STRING && accountTable.MatchString(n.Value)
		case *ast.CallExpr:
			if calledMethod(n) != "Model" || len(n.Args) != 1 || !chainStartsWith(n, "NewSelect") {
				return true
			}
			argument := n.Args[0]
			if address, ok := argument.(*ast.UnaryExpr); ok {
				argument = address.X
			}
			name, isName := argument.(*ast.Ident)
			if isName && accounts[name.Name] || !isName && namesAccountType(argument) {
				reads = append(reads, n.Pos())
			}
		}
		return true
	})
	return reads, sql
}

// constructedType is the type a new value is built from, or nil.
func constructedType(value ast.Expr) ast.Expr {
	switch v := value.(type) {
	case *ast.CompositeLit:
		return v.Type
	case *ast.UnaryExpr:
		return constructedType(v.X)
	case *ast.CallExpr:
		if name, ok := v.Fun.(*ast.Ident); ok && (name.Name == "make" || name.Name == "new") {
			return v.Args[0]
		}
	}
	return nil
}

func namesAccountType(node ast.Node) bool {
	found := false
	ast.Inspect(node, func(node ast.Node) bool {
		if selector, ok := node.(*ast.SelectorExpr); ok && selector.Sel.Name == "SocialAccount" {
			found = true
		}
		return !found
	})
	return found
}

func calledMethod(call *ast.CallExpr) string {
	if selector, ok := call.Fun.(*ast.SelectorExpr); ok {
		return selector.Sel.Name
	}
	return ""
}

func chainStartsWith(call *ast.CallExpr, method string) bool {
	for {
		if calledMethod(call) == method {
			return true
		}
		selector, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return false
		}
		if call, ok = selector.X.(*ast.CallExpr); !ok {
			return false
		}
	}
}
