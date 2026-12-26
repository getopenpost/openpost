package aiusage

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/stretchr/testify/require"
)

type pricedGenerator struct{ calls int }

func (g *pricedGenerator) ProviderName() string    { return "openai" }
func (g *pricedGenerator) SupportsWebSearch() bool { return true }
func (g *pricedGenerator) Generate(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
	g.calls++
	usd := .00001235
	return ai.GenerateResult{Text: "draft", Model: "gpt-6-luna", Usage: ai.Usage{CostUSD: &usd, InputTokens: 100, OutputTokens: 5, TotalTokens: 105}}, nil
}

func TestTrackedGenerationAttributesRepairsAndCountsAnExplicitRewriteOnce(t *testing.T) {
	svc, ws, user := seedDecisionUsageWorkspace(t)
	g := &pricedGenerator{}
	tracked := svc.Track(g, "post_draft")
	require.True(t, tracked.(interface{ SupportsWebSearch() bool }).SupportsWebSearch())
	req := ai.GenerateRequest{Model: "gpt-6-luna"}
	_, err := tracked.Generate(t.Context(), req)
	require.Error(t, err)
	require.Zero(t, g.calls)
	ctx := WithActor(t.Context(), ws, user)
	for range 2 {
		_, err = tracked.Generate(ctx, req)
		require.NoError(t, err)
	}
	_, err = svc.Generate(t.Context(), EditorIdentity{WorkspaceID: ws, UserID: user, Operation: "post_rewrite", RunID: "rewrite", Step: 1}, tracked, req)
	require.NoError(t, err)
	calls, err := svc.List(ctx, ws, user)
	require.NoError(t, err)
	require.Len(t, calls, 3)
	operations := make([]string, 0, len(calls))
	for _, c := range calls {
		require.Equal(t, "openai", c.Provider)
		require.Equal(t, "completed", c.State)
		require.EqualValues(t, 12, *c.CostMicrousd)
		operations = append(operations, c.Operation)
	}
	require.ElementsMatch(t, []string{"post_draft", "post_draft", "post_rewrite"}, operations)
}
