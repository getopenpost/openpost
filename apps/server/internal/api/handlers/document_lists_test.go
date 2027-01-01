package handlers

import (
	"cmp"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"io/fs"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Discover document-bearing Bun models in the server, including service-local rows.
func TestDocumentListQueries(t *testing.T) {
	fset := token.NewFileSet()
	functions := map[*ast.FuncDecl]string{}
	documents := map[string][]string{}
	field := regexp.MustCompile("^(Document|Snapshot|Scene|Recipe|Transcript|Definition|Draft|Published|Results|RunPayload)(JSON)?$")
	err := filepath.WalkDir("../..", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		require.NoError(t, err)
		for node := range ast.Preorder(file) {
			if fn, ok := node.(*ast.FuncDecl); ok && fn.Body != nil {
				functions[fn] = file.Name.Name
			}
			ts, ok := node.(*ast.TypeSpec)
			if !ok {
				continue
			}
			st, ok := ts.Type.(*ast.StructType)
			if !ok || !slices.ContainsFunc(st.Fields.List, func(f *ast.Field) bool { return types.ExprString(f.Type) == "bun.BaseModel" }) {
				continue
			}
			model := file.Name.Name + "." + ts.Name.Name
			for _, f := range st.Fields.List {
				if len(f.Names) == 0 || !field.MatchString(f.Names[0].Name) {
					continue
				}
				col := strings.ToLower(strings.ReplaceAll(f.Names[0].Name, "JSON", "_json"))
				if f.Tag != nil {
					tag := reflect.StructTag(strings.Trim(f.Tag.Value, "`")).Get("bun")
					col = cmp.Or(strings.SplitN(tag, ",", 2)[0], col)
				}
				if col != "-" {
					documents[model] = append(documents[model], col)
				}
			}
		}
		return nil
	})
	require.NoError(t, err)
	delete(documents, "voiceprofiles.profileRow") // MaxDefinitionBytes caps these preferences at 64 KiB.
	require.Contains(t, documents, "models.VideoProjectRevision")
	for fn, pkg := range functions {
		checkDocumentLists(t, fset, pkg, fn, documents)
	}
}

func checkDocumentLists(t *testing.T, fset *token.FileSet, pkg string, fn *ast.FuncDecl, documents map[string][]string) {
	rows := map[string][]string{}
	ast.PreorderStack(fn.Body, nil, func(n ast.Node, stack []ast.Node) bool {
		if a, ok := n.(*ast.ArrayType); ok {
			model := strings.TrimPrefix(types.ExprString(a.Elt), "*")
			if !strings.Contains(model, ".") {
				model = pkg + "." + model
			}
			for _, outer := range slices.Backward(stack) {
				switch v := outer.(type) {
				case *ast.ValueSpec:
					rows["&"+v.Names[0].Name] = documents[model]
					return true
				case *ast.AssignStmt:
					rows["&"+types.ExprString(v.Lhs[0])] = documents[model]
					return true
				case ast.Stmt:
					return true
				}
			}
		}
		call, ok := n.(*ast.CallExpr)
		if !ok || len(rows) == 0 {
			return true
		}
		if _, nested := stack[len(stack)-1].(*ast.SelectorExpr); nested {
			return true
		}
		// Walk only the receiver, so a subquery's limit cannot satisfy the outer read.
		var cols, excluded []string
		// Runs and RunSummaries supply their own projections. The style picker uses the whole bounded style.
		key := pkg + "." + fn.Name.Name
		projected := key == "workflows.listRuns" || key == "editorpreferences.Context"
		limited := false
		for c := call; c != nil; {
			sel, ok := c.Fun.(*ast.SelectorExpr)
			if !ok {
				break
			}
			switch sel.Sel.Name {
			case "NewInsert", "NewDelete", "NewUpdate", "Returning":
				return true
			case "Model", "Scan", "ScanAndCount":
				for _, arg := range c.Args {
					if name := types.ExprString(arg); len(rows[name]) > 0 {
						cols = rows[name]
					}
				}
			case "Column":
				projected = len(c.Args) > 0 && !slices.ContainsFunc(c.Args, func(a ast.Expr) bool { return strings.Contains(types.ExprString(a), "*") })
			case "ExcludeColumn":
				for _, arg := range c.Args {
					excluded = append(excluded, strings.Trim(types.ExprString(arg), "\""))
				}
			case "Limit":
				limited = len(c.Args) > 0 && types.ExprString(c.Args[0]) != "0"
			}
			c, _ = sel.X.(*ast.CallExpr)
		}
		for _, col := range cols {
			if !limited || (!projected && !slices.Contains(excluded, col)) {
				t.Errorf("%s %s needs an explicit projection and bounded page for %v", fset.Position(call.Pos()), fn.Name, cols)
				break
			}
		}
		return true
	})
}
