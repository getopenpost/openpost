package webhtml

import (
	"context"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

const releaseArticle = `<!doctype html><title>Release notes</title><nav><a href="/">Home</a></nav><main><article><h1>Release notes</h1>
<p>The harbour office opened its new logbook today, and every crew can write in it before they leave.</p>
<p>Each entry keeps the tide, the wind and the names on board, so nobody has to remember them later.</p>
<p>Old pages were scanned over the winter, and the first ones go back more than a hundred years.</p>
</article></main>`

func TestExtractArticleReadsTheMainText(t *testing.T) {
	t.Parallel()
	page := &url.URL{Scheme: "https", Host: "harbour.example", Path: "/notes"}
	article, err := ExtractArticle(t.Context(), []byte(releaseArticle), page)
	require.NoError(t, err)
	require.Equal(t, "Release notes", article.Title)
	require.True(t, strings.HasPrefix(article.Text, "The harbour office opened its new logbook today"), article.Text)
	require.True(t, strings.HasSuffix(strings.TrimSpace(article.Text), "more than a hundred years."), article.Text)
	require.NotContains(t, article.Text, "Home")

	deep := strings.Repeat("<div>", maxArticleDepth) + releaseArticle
	_, err = ExtractArticle(t.Context(), []byte(deep), page)
	require.ErrorIs(t, err, ErrTooComplex)
}

// Readability would parse this again by itself.
//
//nolint:paralleltest // It counts the allocations of the whole process.
func TestExtractArticleNeverOpensNoscript(t *testing.T) {
	page := &url.URL{Scheme: "https", Host: "harbour.example", Path: "/notes"}
	hidden := "<noscript>" + unclosedTags(200, 400) + "</noscript></article>"
	body := []byte(strings.Replace(releaseArticle, "</article>", hidden, 1))
	require.Less(t, len(body), 20<<10)
	allocations := testing.AllocsPerRun(1, func() {
		article, err := ExtractArticle(t.Context(), body, page)
		require.NoError(t, err)
		require.Contains(t, article.Text, "The harbour office")
	})
	require.Less(t, allocations, 20_000.0, "the tags inside would make 80,000 elements")
}

// endingContext ends after it was asked left times.
type endingContext struct {
	context.Context
	left int
}

func (c *endingContext) Err() error {
	if c.left--; c.left < 0 {
		return context.Canceled
	}
	return nil
}

func TestExtractArticleStopsWithItsContext(t *testing.T) {
	t.Parallel()
	const plenty = 1_000_000
	parsing, all := &endingContext{t.Context(), plenty}, &endingContext{t.Context(), plenty}
	_, err := Parse(parsing, []byte(releaseArticle))
	require.NoError(t, err)
	_, err = ExtractArticle(all, []byte(releaseArticle), &url.URL{})
	require.NoError(t, err)
	require.Greater(t, parsing.left-all.left, 5, "the context is looked at while the article is searched")

	ending := &endingContext{t.Context(), plenty - parsing.left}
	_, err = ExtractArticle(ending, []byte(releaseArticle), &url.URL{})
	require.ErrorIs(t, err, context.Canceled)
}
