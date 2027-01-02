// Package sourcetest reads the server's own source, for tests that keep a rule
// the compiler cannot express.
package sourcetest

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

const module = "github.com/openpost/backend/"

// EachFile visits every production Go file of the server, except those in the
// package the rule belongs to. Names are relative to apps/server.
func EachFile(t *testing.T, owner string, visit func(name string, files *token.FileSet, file *ast.File)) {
	t.Helper()
	root := moduleRoot(t)
	visited := 0
	for _, tree := range []string{"internal", "cmd"} {
		require.NoError(t, filepath.WalkDir(filepath.Join(root, tree), func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			name, err := filepath.Rel(root, path)
			if err != nil || strings.HasPrefix(filepath.ToSlash(name), owner+"/") {
				return err
			}
			files := token.NewFileSet()
			file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
			if err != nil {
				return err
			}
			visited++
			visit(filepath.ToSlash(name), files, file)
			return nil
		}))
	}
	require.Greater(t, visited, 500, "the whole server source is checked")
}

// moduleRoot is the folder of go.mod, above the package under test.
func moduleRoot(t *testing.T) string {
	t.Helper()
	for root := "."; ; root = filepath.Join(root, "..") {
		if _, err := os.Stat(filepath.Join(root, "go.mod")); err == nil {
			return root
		}
		absolute, err := filepath.Abs(root)
		require.NoError(t, err)
		require.NotEqual(t, filepath.Dir(absolute), absolute, "the test must run inside the server's module")
	}
}

// Uses adds to uses every function that mentions something exported by the
// given package, by the name it is exported under. It follows the import, so an
// alias changes nothing, and a dot import is a use of ".".
func Uses(uses map[string][]string, name string, file *ast.File, owner string) {
	for _, spec := range file.Imports {
		if path, err := strconv.Unquote(spec.Path.Value); err != nil || path != module+owner {
			continue
		}
		local := owner[strings.LastIndex(owner, "/")+1:]
		if spec.Name != nil {
			local = spec.Name.Name
		}
		if local == "." {
			uses["."] = append(uses["."], name)
			continue
		}
		for _, declaration := range file.Decls {
			function := "package"
			if declared, ok := declaration.(*ast.FuncDecl); ok {
				function = declared.Name.Name
			}
			ast.Inspect(declaration, func(node ast.Node) bool {
				selector, ok := node.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				caller := name + " " + function
				if from, ok := selector.X.(*ast.Ident); ok && from.Name == local && !slices.Contains(uses[selector.Sel.Name], caller) {
					uses[selector.Sel.Name] = append(uses[selector.Sel.Name], caller)
				}
				return true
			})
		}
	}
}

// RequireCallers fails unless exactly the reviewed functions use each of the
// reviewed names, and nobody imports the package with a dot.
func RequireCallers(t *testing.T, reviewed, uses map[string][]string) {
	t.Helper()
	require.Empty(t, uses["."], "a dot import hides who uses the package")
	for name, callers := range reviewed {
		require.ElementsMatch(t, callers, uses[name], "%s: add a caller only after reviewing it", name)
	}
}
