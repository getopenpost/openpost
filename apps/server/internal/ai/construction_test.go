package ai_test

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

// Only the composition root may construct paid providers. Check imported
// selectors (including aliases), so renaming a local variable cannot mask a client.
func TestPaidClientsAreBuiltOnlyAtStartup(t *testing.T) {
	root := "../.."
	files := token.NewFileSet()
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == "vendor" || d.Name() == "node_modules" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") || path == filepath.Join(root, "cmd/openpost/main.go") {
			return nil
		}
		imports, err := parser.ParseFile(files, path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, spec := range imports.Imports {
			if spec.Path.Value != `"github.com/openpost/backend/internal/ai"` {
				continue
			}
			name := "ai"
			if spec.Name != nil {
				name = spec.Name.Name
			}
			require.NotEqual(t, ".", name, path)
			file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
			if err != nil {
				return err
			}
			ast.Inspect(file, func(n ast.Node) bool {
				expr, ok := n.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				id, ok := expr.X.(*ast.Ident)
				if !ok || id.Name != name {
					return true
				}
				switch expr.Sel.Name {
				case "NewOpenAI", "NewOpenRouter", "NewFalImages", "NewOpenAIImages", "OperatorWork":
					if expr.Sel.Name == "OperatorWork" && path == filepath.Join(root, "internal/services/ownerissues/triage.go") {
						return true
					}
					t.Errorf("%s: use the AI client supplied at startup", files.Position(expr.Pos()))
				}
				return true
			})
		}
		return nil
	})
	require.NoError(t, err)
}
