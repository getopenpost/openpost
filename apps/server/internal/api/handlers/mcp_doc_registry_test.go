package handlers

import (
	"bufio"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"unicode"

	"github.com/stretchr/testify/require"
)

// docsContentRoot is apps/docs/content/docs, the source of every page the
// registry points at.
func docsContentRoot(t *testing.T) string {
	t.Helper()
	_, caller, _, ok := runtime.Caller(0)
	require.True(t, ok, "runtime caller is available")
	return filepath.Join(filepath.Dir(caller), "..", "..", "..", "..", "docs")
}

// TestMCPDocRegistryPathsExist keeps search_docs from sending agents to
// moved pages: every path must be an authored page, not a redirect source,
// and every anchor must be a heading on that page.
func TestMCPDocRegistryPathsExist(t *testing.T) {
	t.Parallel()
	docsRoot := docsContentRoot(t)
	redirects := docsRedirectSources(t, filepath.Join(docsRoot, "public", "_redirects"))
	seen := map[string]bool{}
	for _, entry := range mcpDocRegistry {
		require.False(t, seen[entry.Path], "duplicate registry path %s", entry.Path)
		seen[entry.Path] = true
		require.True(t, strings.HasPrefix(entry.Path, "/docs"), "path %s must start with /docs", entry.Path)
		require.NotEmpty(t, entry.Title)
		require.NotEmpty(t, entry.Snippet)
		require.NotEmpty(t, entry.Keywords)

		page, anchor, _ := strings.Cut(strings.TrimPrefix(entry.Path, "/docs"), "#")
		require.False(t, redirects[page], "%s is a redirect source; point the registry at its target", entry.Path)
		source := docsPageSource(t, filepath.Join(docsRoot, "content", "docs"), page)
		require.NotEmpty(t, source, "%s has no page under apps/docs/content/docs", entry.Path)
		if anchor != "" {
			require.Contains(t, docsHeadingSlugs(t, source), anchor, "%s names a heading the page does not have", entry.Path)
		}
	}
}

func TestMCPSearchDocsCoversEditorsWorkflowsAndSelfHosting(t *testing.T) {
	t.Parallel()
	handler := &MCPHandler{}
	cases := map[string]string{
		"add captions to a video":           "/docs/video-editor/speech",
		"design a carousel":                 "/docs/image-editor/pages-and-carousels",
		"workflow trigger from a feed":      "/docs/workflows/triggers",
		"oidc single sign-on":               "/docs/self-hosting/sso",
		"agent edits the video timeline":    "/docs/mcp/mcp-guide/video-editing",
		"cli command flags":                 "/docs/automate/cli/reference",
		"back up and upgrade my instance":   "/docs/self-hosting/maintenance",
		"mcp tool list and their arguments": "/docs/mcp/mcp-guide/tool-reference",
	}
	for query, want := range cases {
		result, mcpErr := handler.searchDocs(map[string]any{"query": query, "limit": 3})
		require.Nil(t, mcpErr, query)
		results := result.(map[string]any)["structuredContent"].(map[string]any)["results"].([]map[string]any)
		paths := make([]string, 0, len(results))
		for _, hit := range results {
			paths = append(paths, hit["path"].(string))
		}
		require.Contains(t, paths, want, "query %q", query)
	}
}

func docsRedirectSources(t *testing.T, path string) map[string]bool {
	t.Helper()
	file, err := os.Open(path)
	require.NoError(t, err, "docs redirects are readable")
	defer file.Close()
	sources := map[string]bool{}
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) >= 2 && !strings.HasPrefix(fields[0], "#") {
			sources[strings.TrimSuffix(fields[0], "/")] = true
		}
	}
	require.NoError(t, scanner.Err())
	return sources
}

func docsPageSource(t *testing.T, contentRoot, page string) string {
	t.Helper()
	page = strings.Trim(page, "/")
	candidates := []string{filepath.Join(contentRoot, "index.mdx")}
	if page != "" {
		candidates = []string{
			filepath.Join(contentRoot, filepath.FromSlash(page)+".mdx"),
			filepath.Join(contentRoot, filepath.FromSlash(page), "index.mdx"),
		}
	}
	for _, candidate := range candidates {
		if raw, err := os.ReadFile(candidate); err == nil {
			return string(raw)
		}
	}
	return ""
}

// docsHeadingSlugs approximates the github-slugger ids Fumadocs gives
// Markdown headings.
func docsHeadingSlugs(t *testing.T, source string) []string {
	t.Helper()
	var slugs []string
	for _, line := range strings.Split(source, "\n") {
		trimmed := strings.TrimLeft(line, "#")
		if len(trimmed) == len(line) || !strings.HasPrefix(trimmed, " ") {
			continue
		}
		var slug strings.Builder
		for _, r := range strings.ToLower(strings.TrimSpace(trimmed)) {
			switch {
			case unicode.IsLetter(r), unicode.IsDigit(r), r == '-', r == '_':
				slug.WriteRune(r)
			case r == ' ':
				slug.WriteRune('-')
			}
		}
		slugs = append(slugs, slug.String())
	}
	return slugs
}
