package handlers

import (
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAnOutageDoesNotSayThePostIsGone(t *testing.T) {
	t.Parallel()
	f := newSavingTest(t)
	created, err := f.app.Create(t.Context(), "user-1", CreatePublicationBody{WorkspaceID: "ws-1", Title: "Launch"})
	require.NoError(t, err)

	requireProblem := func(id string, status int) {
		t.Helper()
		_, err := f.app.Get(t.Context(), "user-1", id)
		var problem *ErrorModel
		require.ErrorAs(t, err, &problem)
		require.Equal(t, status, problem.Status, problem.Detail)
	}
	requireProblem("nothing-here", http.StatusNotFound)

	_, err = f.db.ExecContext(t.Context(), "ALTER TABLE publications RENAME TO publications_away")
	require.NoError(t, err)
	requireProblem(created.ID, http.StatusInternalServerError)
}

// "Not found" for any error hides outages from people and from our reports.
// missingProblem tells the two apart.
func TestNotFoundIsNeverTheAnswerToAnyError(t *testing.T) {
	t.Parallel()
	paths, err := filepath.Glob("*.go")
	require.NoError(t, err)
	files := token.NewFileSet()
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
		require.NoError(t, err)
		for _, pos := range notFoundForAnyError(file) {
			t.Errorf("%s answers \"not found\" for any error. Use missingProblem", files.Position(pos))
		}
	}
}

func TestNotFoundForAnyErrorIsRecognized(t *testing.T) {
	t.Parallel()
	for source, want := range map[string]bool{
		`if err != nil { return huma.Error404NotFound("gone") }`:                                                    true,
		`if err := load(); err != nil || row.ID == "" { return nil, huma.Error404NotFound("gone") }`:                true,
		`if err != nil { return wrap(ctx, huma.Error404NotFound("gone")) }`:                                         true,
		`if errors.Is(err, sql.ErrNoRows) { return huma.Error404NotFound("gone") }`:                                 false,
		`if err != nil { if errors.Is(err, errGone) { return huma.Error404NotFound("gone") } }`:                     false,
		`if err != nil { return missingProblem(err, "gone") }`:                                                      false,
		`if row.ID == "" { return huma.Error404NotFound("gone") }`:                                                  false,
		`if err != nil && errors.Is(err, errGone) { return huma.Error404NotFound("gone") }`:                         false,
		`if err != nil { return huma.Error500InternalServerError("failed") }; return huma.Error404NotFound("gone")`: false,
	} {
		file, err := parser.ParseFile(token.NewFileSet(), "", "package p\nfunc f() {"+source+"}", parser.SkipObjectResolution)
		require.NoError(t, err, source)
		require.Equal(t, want, len(notFoundForAnyError(file)) > 0, source)
	}
}

// notFoundForAnyError finds the "not found" answers returned straight from a
// branch that every error takes.
func notFoundForAnyError(node ast.Node) []token.Pos {
	var found []token.Pos
	ast.Inspect(node, func(node ast.Node) bool {
		branch, ok := node.(*ast.IfStmt)
		if !ok || !takenByAnyError(branch.Cond) {
			return true
		}
		for _, statement := range branch.Body.List {
			answer, ok := statement.(*ast.ReturnStmt)
			if !ok {
				continue
			}
			ast.Inspect(answer, func(node ast.Node) bool {
				if name, ok := node.(*ast.SelectorExpr); ok && name.Sel.Name == "Error404NotFound" {
					found = append(found, name.Pos())
				}
				return true
			})
		}
		return true
	})
	return found
}

func takenByAnyError(condition ast.Expr) bool {
	binary, ok := condition.(*ast.BinaryExpr)
	if !ok {
		return false
	}
	if binary.Op == token.LOR {
		return takenByAnyError(binary.X) || takenByAnyError(binary.Y)
	}
	name, named := binary.X.(*ast.Ident)
	null, compared := binary.Y.(*ast.Ident)
	return binary.Op == token.NEQ && named && compared && null.Name == "nil" &&
		(name.Name == "err" || strings.HasSuffix(name.Name, "Err"))
}
