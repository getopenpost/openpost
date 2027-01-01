package netguard

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Production code builds its clients and dialers here, so redirects, timeouts
// and the rule that tests stay on this machine hold for every connection.
func TestOutboundConnectionsGoThroughNetguard(t *testing.T) {
	t.Parallel()

	serverRoot, err := filepath.Abs(filepath.Join("..", ".."))
	require.NoError(t, err)
	files := token.NewFileSet()
	var violations []string
	err = filepath.WalkDir(serverRoot, func(name string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			if name == filepath.Join(serverRoot, "internal", "netguard") || entry.Name() == "vendor" || entry.Name() == "testdata" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(files, name, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(file, func(node ast.Node) bool {
			if what := ownConnection(file, node); what != "" {
				violations = append(violations, files.Position(node.Pos()).String()+": "+what)
			}
			return true
		})
		return nil
	})
	require.NoError(t, err)
	require.Empty(t, violations, "code outside internal/netguard must build HTTP clients and dialers through netguard")
}

func TestOwnConnectionsAreFound(t *testing.T) {
	t.Parallel()
	for statement, want := range map[string]string{
		`_ = web.Client{}`:                        "bare web.Client{}",
		`_ = &web.Transport{}`:                    "bare web.Transport{}",
		`var client web.Client`:                   "value declaration of web.Client",
		`_ = new(web.Client)`:                     "new(web.Client)",
		`_, _ = web.Get("https://example.com")`:   "call to web.Get",
		`_ = web.DefaultClient`:                   "use of web.DefaultClient",
		`_ = net.Dialer{}`:                        "bare net.Dialer{}",
		`_, _ = net.Dial("tcp", "example.com:1")`: "call to net.Dial",
		`_ = web.StatusOK`:                        "",
		`var dialer *net.Dialer`:                  "",
		`_ = net.ParseIP("192.0.2.1")`:            "",
	} {
		source := "package example\nimport (\n\"net\"\nweb \"net/http\"\n)\nfunc run() {\n" + statement + "\n}\n"
		file, err := parser.ParseFile(token.NewFileSet(), "example.go", source, 0)
		require.NoError(t, err)
		found := ""
		ast.Inspect(file, func(node ast.Node) bool {
			if found == "" {
				found = ownConnection(file, node)
			}
			return true
		})
		require.Equal(t, want, found, statement)
	}
}

// ownConnection names the client, transport, dialer or call a node builds on
// its own, or returns an empty string.
func ownConnection(file *ast.File, node ast.Node) string {
	builds := func(expr ast.Expr) string {
		if name := selected(file, expr, "net/http", "Client", "Transport"); name != "" {
			return name
		}
		return selected(file, expr, "net", "Dialer")
	}
	switch node := node.(type) {
	case *ast.CompositeLit:
		if name := builds(node.Type); name != "" {
			return "bare " + name + "{}"
		}
	case *ast.ValueSpec:
		if name := builds(node.Type); name != "" {
			return "value declaration of " + name
		}
	case *ast.CallExpr:
		if called, ok := node.Fun.(*ast.Ident); ok && called.Name == "new" && len(node.Args) == 1 {
			if name := builds(node.Args[0]); name != "" {
				return "new(" + name + ")"
			}
		}
		if name := selected(file, node.Fun, "net/http", "Get", "Post", "PostForm", "Head"); name != "" {
			return "call to " + name
		}
		if name := selected(file, node.Fun, "net", "Dial", "DialTimeout", "DialTCP", "DialUDP", "DialIP"); name != "" {
			return "call to " + name
		}
	case *ast.SelectorExpr:
		if name := selected(file, node, "net/http", "DefaultClient", "DefaultTransport"); name != "" {
			return "use of " + name
		}
	}
	return ""
}

// selected returns how the file writes one of the names of an imported package,
// or an empty string when the expression is something else.
func selected(file *ast.File, expr ast.Expr, importPath string, names ...string) string {
	selector, ok := expr.(*ast.SelectorExpr)
	if !ok || !slices.Contains(names, selector.Sel.Name) {
		return ""
	}
	qualifier, ok := selector.X.(*ast.Ident)
	if !ok {
		return ""
	}
	for _, imported := range file.Imports {
		if strings.Trim(imported.Path.Value, `"`) != importPath {
			continue
		}
		name := path.Base(importPath)
		if imported.Name != nil {
			name = imported.Name.Name
		}
		if qualifier.Name == name {
			return name + "." + selector.Sel.Name
		}
	}
	return ""
}
