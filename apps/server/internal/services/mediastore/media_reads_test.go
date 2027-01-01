package mediastore_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Files that name, write or delete a media row's object. Everything else
// reaches stored media through mediastore.OpenMedia, OpenMediaAt and
// CheckMedia, which refuse unfinished uploads and check sealed ones.
var filePathOwners = map[string]bool{
	"api/handlers/media_upload.go":              true,
	"api/handlers/media_upload_multipart.go":    true,
	"api/handlers/media_upload_sessions.go":     true,
	"models/media.go":                           true,
	"services/medialifecycle/service.go":        true,
	"services/medialifecycle/upload_objects.go": true,
	"services/mediauploadverify/verify.go":      true,
	"services/publicationcards/service.go":      true,
	"services/publicurl/media.go":               true,
	"services/workspacedeletion/service.go":     true,
}

// Functions that may read an object by its key. The first group handles uploads
// before they are finished, or a key that ReadableKey returned. The second reads
// objects that are not the file of a media row.
var rawReaders = map[string]bool{
	"api/handlers/media_serving.go redirectToStoredObject":        true,
	"api/handlers/media_serving.go serveStoredObject":             true,
	"api/handlers/media_upload_multipart.go storedObjectExists":   true,
	"api/handlers/media_upload_sessions.go readDirectMediaUpload": true,
	"services/mediauploadverify/verify.go verify":                 true,
	"api/handlers/media_upload.go readStoredUpload":               true,

	"api/handlers/media_caption.go readCaptionThumbnail":  true,
	"api/handlers/profile.go serveAvatar":                 true,
	"services/appbranding/images.go OpenImage":            true,
	"services/imagegeneration/openai.go recoverOpenAI":    true,
	"services/publicationcards/service.go avatarBytes":    true,
	"services/themes/assets.go OpenAsset":                 true,
	"services/themes/resources.go validateOwnedResources": true,
}

// Queries that select file_path without reading the file it names.
var pathOnlyQueries = map[string]bool{
	"api/handlers/mcp_editor_agent.go withExportLinks":       true,
	"services/workspacedeletion/service.go StoredObjectKeys": true,
}

func TestStoredMediaIsReadThroughItsRow(t *testing.T) {
	t.Parallel()
	root := filepath.Join("..", "..")
	scanned := 0
	require.NoError(t, filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		name, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		name = filepath.ToSlash(name)
		if strings.HasPrefix(name, "services/mediastore/") {
			return nil
		}
		scanned++
		for _, problem := range mediaReadProblems(t, name, path, nil) {
			t.Error(problem)
		}
		return nil
	}))
	require.Greater(t, scanned, 500, "the scan covers the server")
}

func TestTheMediaReadRulesCatchEachMistake(t *testing.T) {
	t.Parallel()
	for name, body := range map[string]string{
		"key in a variable": `key := filepath.Base(media.FilePath); return storage.Open(ctx, key)`,
		"method value":      `open := storage.Open; return open(ctx, key)`,
		"range read":        `return ranged.OpenRange(ctx, key, 4)`,
		"package function":  `return mediastore.CheckObject(ctx, storage, key)`,
		"missing hash":      `return db.NewSelect().Column("file_path", "size").Scan(ctx)`,
		"missing size":      `return db.NewSelect().Column("file_path", "file_hash").Scan(ctx)`,
	} {
		source := `package handlers
import "github.com/openpost/backend/internal/services/mediastore"
func read() error { ` + body + ` }`
		require.Len(t, mediaReadProblems(t, "api/handlers/media_upload_sessions.go", name, source), 1, name)
	}
	allowed := `package handlers
import "os"
func read() error { if file.Open == nil { file.Open() }; os.Open(name); return db.NewSelect().Column("file_path", "file_hash", "size").Scan(ctx) }`
	require.Empty(t, mediaReadProblems(t, "api/handlers/media_upload_sessions.go", "allowed", allowed))
}

// mediaReadProblems parses a file, or the given source, and lists what breaks
// the rules above.
func mediaReadProblems(t *testing.T, name, path string, source any) []string {
	t.Helper()
	files := token.NewFileSet()
	file, err := parser.ParseFile(files, path, source, parser.SkipObjectResolution)
	require.NoError(t, err)
	packages := map[string]bool{}
	for _, spec := range file.Imports {
		imported, _ := strconv.Unquote(spec.Path.Value)
		packages[filepath.Base(imported)] = true
		if spec.Name != nil {
			packages[spec.Name.Name] = true
		}
	}
	var problems []string
	report := func(node ast.Node, message string) {
		problems = append(problems, files.Position(node.Pos()).String()+": "+message)
	}
	for _, declaration := range file.Decls {
		function := name
		if declared, ok := declaration.(*ast.FuncDecl); ok {
			function += " " + declared.Name.Name
		}
		calls := map[*ast.SelectorExpr]int{}
		compared := map[ast.Expr]bool{}
		ast.Inspect(declaration, func(node ast.Node) bool {
			if comparison, ok := node.(*ast.BinaryExpr); ok {
				compared[comparison.X], compared[comparison.Y] = true, true
			}
			if call, ok := node.(*ast.CallExpr); ok {
				if selector, ok := call.Fun.(*ast.SelectorExpr); ok {
					calls[selector] = len(call.Args)
					if selector.Sel.Name == "Column" && names(call.Args, "file_path") && (!names(call.Args, "file_hash") || !names(call.Args, "size")) && !pathOnlyQueries[function] {
						report(call, "select file_hash and size with file_path; reading the file needs them")
					}
				}
			}
			selector, ok := node.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			if selector.Sel.Name == "FilePath" && !filePathOwners[name] {
				report(selector, "only the owners of stored media use FilePath; read the file with mediastore.OpenMedia")
			}
			if arguments, called := calls[selector]; !compared[selector] && isRawRead(selector, packages, arguments, called) && !rawReaders[function] {
				report(selector, "read media with mediastore.OpenMedia, OpenMediaAt or CheckMedia, not by its key")
			}
			return true
		})
	}
	return problems
}

func isRawRead(selector *ast.SelectorExpr, packages map[string]bool, arguments int, called bool) bool {
	receiver, _ := selector.X.(*ast.Ident)
	fromPackage := receiver != nil && packages[receiver.Name]
	switch selector.Sel.Name {
	case "OpenSeeker", "OpenRange", "PresignRead", "CheckObject":
		return true
	case "Open":
		// storage.Open takes a context and a key; files, sockets and ciphers do not.
		return !fromPackage && (!called || arguments == 2)
	default:
		return false
	}
}

func names(arguments []ast.Expr, column string) bool {
	return slices.ContainsFunc(arguments, func(argument ast.Expr) bool {
		literal, ok := argument.(*ast.BasicLit)
		return ok && literal.Value == strconv.Quote(column)
	})
}
