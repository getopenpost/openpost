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
		ast.Inspect(file, func(node ast.Node) bool {
			lit, ok := node.(*ast.CompositeLit)
			if !ok {
				return true
			}
			var name string
			switch typ := lit.Type.(type) {
			case *ast.SelectorExpr:
				name = typ.Sel.Name
			case *ast.Ident:
				name = typ.Name
			}
			switch name {
			case "ActorFacts", "Actor", "MuteActor":
				if relative == "internal/api/middleware/auth.go" && name == "ActorFacts" {
					constructors++
					return true
				}
				t.Errorf("%s constructs a partial actor. Use the authenticated actor or restore its snapshot", files.Position(lit.Pos()))
			}
			return true
		})
		return nil
	}
	for _, directory := range []string{"cmd", "internal"} {
		require.NoError(t, filepath.WalkDir(filepath.Join(root, directory), inspect))
	}
	require.Equal(t, 1, constructors, "only authentication constructs a request actor")
}
