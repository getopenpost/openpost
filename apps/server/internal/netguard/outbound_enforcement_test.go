package netguard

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

func TestNoBareOutboundHTTPClientsOutsideNetguard(t *testing.T) {
	t.Parallel()

	serverRoot, err := filepath.Abs(filepath.Join("..", ".."))
	require.NoError(t, err)
	netguardDir := filepath.Join(serverRoot, "internal", "netguard")
	fset := token.NewFileSet()
	var violations []string

	err = filepath.WalkDir(serverRoot, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			if path == netguardDir || d.Name() == "vendor" || d.Name() == "testdata" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, parseErr := parser.ParseFile(fset, path, nil, 0)
		if parseErr != nil {
			return parseErr
		}
		httpAliases := map[string]bool{}
		for _, imp := range file.Imports {
			if strings.Trim(imp.Path.Value, `"`) != "net/http" {
				continue
			}
			if imp.Name != nil && imp.Name.Name != "_" && imp.Name.Name != "." {
				httpAliases[imp.Name.Name] = true
			} else if imp.Name == nil {
				httpAliases["http"] = true
			}
		}
		if len(httpAliases) == 0 {
			return nil
		}
		isHTTPSelector := func(expr ast.Expr, names ...string) (string, bool) {
			sel, ok := expr.(*ast.SelectorExpr)
			if !ok {
				return "", false
			}
			ident, ok := sel.X.(*ast.Ident)
			if !ok || !httpAliases[ident.Name] {
				return "", false
			}
			for _, name := range names {
				if sel.Sel.Name == name {
					return ident.Name + "." + sel.Sel.Name, true
				}
			}
			return "", false
		}
		ast.Inspect(file, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.CompositeLit:
				if sym, ok := isHTTPSelector(node.Type, "Client", "Transport"); ok {
					pos := fset.Position(node.Pos())
					violations = append(violations, pos.String()+": bare "+sym+"{}")
				}
			case *ast.ValueSpec:
				if sym, ok := isHTTPSelector(node.Type, "Client", "Transport"); ok {
					pos := fset.Position(node.Pos())
					violations = append(violations, pos.String()+": value declaration of "+sym)
				}
			case *ast.CallExpr:
				if sym, ok := isHTTPSelector(node.Fun, "Get", "Post", "PostForm", "Head"); ok {
					pos := fset.Position(node.Pos())
					violations = append(violations, pos.String()+": call to "+sym)
				}
				if ident, ok := node.Fun.(*ast.Ident); ok && ident.Name == "new" && len(node.Args) == 1 {
					if sym, ok := isHTTPSelector(node.Args[0], "Client", "Transport"); ok {
						pos := fset.Position(node.Pos())
						violations = append(violations, pos.String()+": new("+sym+")")
					}
				}
			case *ast.SelectorExpr:
				if sym, ok := isHTTPSelector(node, "DefaultClient", "DefaultTransport"); ok {
					pos := fset.Position(node.Pos())
					violations = append(violations, pos.String()+": use of "+sym)
				}
			}
			return true
		})
		return nil
	})
	require.NoError(t, err)
	require.Empty(t, violations, "non-test code outside internal/netguard must construct HTTP clients through netguard")
}
