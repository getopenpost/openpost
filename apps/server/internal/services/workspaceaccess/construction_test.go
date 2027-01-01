package workspaceaccess

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// A handler or job cannot pick a subset of the authenticated fields. Include
// the services whose local Actor and MuteActor names alias ActorFacts.
func TestActorsComeFromAuthenticationOrRestoration(t *testing.T) {
	const root = "../../.."
	files := token.NewFileSet()
	constructors := 0
	inspect := func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)
		if strings.HasPrefix(relative, "internal/services/workspaceaccess/") {
			return nil
		}
		file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		inspectAuthority(file, func(pos token.Pos, name string) {
			if relative == "internal/api/middleware/auth.go" && name == "ActorFacts" {
				constructors++
				return
			}
			t.Errorf("%s constructs a partial %s. Use the authenticated actor or restore its snapshot", files.Position(pos), name)
		})
		return nil
	}
	for _, directory := range []string{"cmd", "internal"} {
		require.NoError(t, filepath.WalkDir(filepath.Join(root, directory), inspect))
	}
	require.Equal(t, 1, constructors, "only authentication constructs a request actor")
}

func inspectAuthority(file *ast.File, report func(token.Pos, string)) {
	ast.Inspect(file, func(node ast.Node) bool {
		switch n := node.(type) {
		case *ast.ValueSpec:
			// An actor assembled field by field starts with an empty declaration.
			if name := authorityType(n.Type); len(n.Values) == 0 && actorType(name) {
				report(n.Pos(), name)
			}
		case *ast.CallExpr:
			if id, ok := n.Fun.(*ast.Ident); ok && id.Name == "new" && len(n.Args) == 1 && actorType(authorityType(n.Args[0])) {
				report(n.Pos(), authorityType(n.Args[0]))
			}
		case *ast.CompositeLit:
			inspectLiteral(n, n.Type, report)
		case *ast.TypeSpec:
			if jobMissingAuthority(file.Name.Name, n) {
				report(n.Pos(), "job without stored authority")
			}
		}
		return true
	})
}

func actorType(name string) bool {
	return name == "ActorFacts" || name == "Actor" || name == "MuteActor"
}

func authorityType(expr ast.Expr) string {
	switch t := expr.(type) {
	case *ast.SelectorExpr:
		return t.Sel.Name
	case *ast.Ident:
		return t.Name
	case *ast.StarExpr:
		return authorityType(t.X)
	}
	return ""
}

func inspectLiteral(lit *ast.CompositeLit, typ ast.Expr, report func(token.Pos, string)) {
	name := authorityType(typ)
	if actorType(name) || name == "StoredAuthority" && len(lit.Elts) > 0 {
		report(lit.Pos(), name)
	}
	// Go allows the element type to be omitted inside collections.
	var elem ast.Expr
	switch t := typ.(type) {
	case *ast.ArrayType:
		elem = t.Elt
	case *ast.MapType:
		elem = t.Value
	default:
		return
	}
	for _, e := range lit.Elts {
		if kv, ok := e.(*ast.KeyValueExpr); ok {
			e = kv.Value
		}
		if inner, ok := e.(*ast.CompositeLit); ok && inner.Type == nil {
			inspectLiteral(inner, elem, report)
		}
	}
}

func jobMissingAuthority(pkg string, decl *ast.TypeSpec) bool {
	name := decl.Name.Name
	st, ok := decl.Type.(*ast.StructType)
	if !ok || (!strings.HasSuffix(name, "Job") && !strings.HasSuffix(name, "Payload")) {
		return false
	}
	// These user IDs identify a notification recipient or an OAuth callback,
	// not a job submitter.
	recipient := pkg == "notifications" && name == "emailDeliveryJob" || pkg == "oauthstate" && name == "Payload"
	var actor bool
	for _, f := range st.Fields.List {
		if authorityType(f.Type) == "StoredAuthority" {
			return false
		}
		for _, id := range f.Names {
			switch id.Name {
			case "UserID":
				actor = actor || !recipient
			case "ActorUserID", "ActorID", "RequestedByID", "SubmittedByID":
				actor = true
			}
		}
	}
	return actor
}

func TestAuthorityConstructionGuard(t *testing.T) {
	for _, tc := range []struct {
		name, source string
		blocked      bool
	}{
		{"actor", "var _ = workspaceaccess.ActorFacts{UserID:id}", true},
		{"assembled actor", "func request(){var a ActorFacts; a.UserID=id}", true},
		{"slice", "var _ = []workspaceaccess.ActorFacts{{UserID:id}}", true},
		{"map", `var _ = map[string]*Actor{"x":{UserID:id}}`, true},
		{"pointer", "func request(){a:=new(ActorFacts); a.UserID=id}", true},
		{"handmade work", "var _ = workspaceaccess.StoredAuthority{UserID:id,WorkspaceID:ws}", true},
		{"zero value", "var _ = workspaceaccess.StoredAuthority{}", false},
		{"decode work", "func restore(){var a workspaceaccess.StoredAuthority; decode(&a)}", false},
		{"payload without authority", "type deliveryJobPayload struct{ UserID string }", true},
		{"job without authority", "type deliveryJob struct { ActorUserID string }", true},
		{"job with authority", "type deliveryJob struct { ActorUserID string; Authority *workspaceaccess.StoredAuthority }", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			file, err := parser.ParseFile(token.NewFileSet(), "example.go", "package example\n"+tc.source, parser.SkipObjectResolution)
			require.NoError(t, err)
			var blocked bool
			inspectAuthority(file, func(token.Pos, string) { blocked = true })
			require.Equal(t, tc.blocked, blocked)
		})
	}
}
