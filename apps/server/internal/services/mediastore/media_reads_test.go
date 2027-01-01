package mediastore_test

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

// Files that name or delete a media row's object. Everything else reads media
// through mediastore.OpenMedia, CheckMedia or MediaSource, which refuse
// unfinished uploads and compare sealed ones with what was checked.
var filePathOwners = map[string]bool{
	"api/handlers/media_serving.go":               true,
	"api/handlers/media_upload.go":                true,
	"api/handlers/media_upload_multipart.go":      true,
	"api/handlers/media_upload_sessions.go":       true,
	"models/media.go":                             true,
	"services/medialifecycle/service.go":          true,
	"services/medialifecycle/upload_objects.go":   true,
	"services/mediauploadverify/verify.go":        true,
	"services/publicationcards/service.go":        true,
	"services/publicurl/media.go":                 true,
	"services/publisher/bluesky_gallery_media.go": true,
	"services/publisher/media_delivery.go":        true,
	"services/workspacedeletion/service.go":       true,
}

var storageReads = map[string]bool{
	"Open": true, "OpenSeeker": true, "OpenRange": true, "CheckObject": true, "PresignRead": true,
}

func TestMediaFilesAreReadThroughTheirRow(t *testing.T) {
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
		files := token.NewFileSet()
		file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		scanned++
		ast.Inspect(file, func(node ast.Node) bool {
			if call, ok := node.(*ast.CallExpr); ok {
				if method, ok := call.Fun.(*ast.SelectorExpr); ok && storageReads[method.Sel.Name] && namesFilePath(call.Args) {
					t.Errorf("%s: read this media with mediastore.OpenMedia, CheckMedia or MediaSource", files.Position(call.Pos()))
				}
			}
			if selector, ok := node.(*ast.SelectorExpr); ok && selector.Sel.Name == "FilePath" && !filePathOwners[name] {
				t.Errorf("%s: only the owners of stored media use FilePath; read the file with mediastore.OpenMedia", files.Position(selector.Pos()))
			}
			return true
		})
		return nil
	}))
	require.Greater(t, scanned, 500, "the scan covers the server")
}

func namesFilePath(arguments []ast.Expr) bool {
	found := false
	for _, argument := range arguments {
		ast.Inspect(argument, func(node ast.Node) bool {
			if selector, ok := node.(*ast.SelectorExpr); ok && selector.Sel.Name == "FilePath" {
				found = true
			}
			return !found
		})
	}
	return found
}
