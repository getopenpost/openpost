package imagegeneration

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

type directImages struct {
	calls  int
	result ai.ImageResponse
	err    error
}

func (d *directImages) GenerateImage(_ context.Context, req ai.ImageRequest) (ai.ImageResponse, error) {
	d.calls++
	if req.Model != ai.DefaultImageModel || req.UserID != "user" {
		return ai.ImageResponse{}, errors.New("wrong model or user")
	}
	return d.result, d.err
}

func TestOpenAIImageRetriesImportWithoutRegeneratingAndKeepsUsage(t *testing.T) {
	s, fal, importer, actor := testImageService(t)
	ctx := t.Context()
	cost, in, out, total := int64(235), int64(5), int64(7), int64(12)
	direct := &directImages{result: ai.ImageResponse{Content: fal.content, RequestID: "req_4", CostMicrousd: &cost, InputTokens: &in, OutputTokens: &out, TotalTokens: &total}}
	s.SetOpenAI(direct)
	run, err := s.Create(ctx, actor, "openai-request", imageRequest())
	require.NoError(t, err)
	payload := runPayload(run.ID)
	importer.fail = true
	require.ErrorIs(t, s.HandleJob(ctx, payload), ErrPending)
	recovering, err := s.Get(ctx, actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "saving", recovering.State)
	require.Equal(t, "estimated", recovering.BillingState)
	require.Equal(t, cost, *recovering.CostMicrousd)
	// Recover a paid generation even when only the legacy provider is configured.
	s = New(s.db, fal, s.storage, importer)
	importer.fail = false
	require.NoError(t, s.HandleJob(ctx, payload))
	require.NoError(t, s.HandleJob(ctx, payload))
	require.Equal(t, 1, direct.calls)
	require.Equal(t, 0, fal.calls)
	require.Equal(t, 2, importer.calls)
	completed, err := s.Get(ctx, actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "completed", completed.State)
	_, err = s.storage.Open(ctx, stagedImageKey(run.ID))
	require.ErrorIs(t, err, fs.ErrNotExist)
	calls, err := aiusage.NewService(s.db).List(ctx, "ws", "user")
	require.NoError(t, err)
	require.Len(t, calls, 1)
	call := calls[0]
	require.Equal(t, "openai", call.Provider)
	require.Equal(t, "req_4", call.ProviderRequestID)
	require.Equal(t, "image_generate", call.Operation)
	require.Equal(t, ai.DefaultImageModel, call.Model)
	require.Equal(t, cost, *call.CostMicrousd)
	require.Equal(t, total, *call.TotalTokens)
	require.Equal(t, in, *call.InputTokens)
	require.Equal(t, out, *call.OutputTokens)
	require.Equal(t, "completed", call.State)
}

func TestOpenAIImageNeverResubmitsAfterAmbiguousOutcome(t *testing.T) {
	s, fal, _, actor := testImageService(t)
	ctx := t.Context()
	direct := &directImages{err: context.DeadlineExceeded}
	s.provider = nil
	s.SetOpenAI(direct)
	run, err := s.Create(ctx, actor, "openai-lost", imageRequest())
	require.NoError(t, err)
	payload := runPayload(run.ID)
	require.NoError(t, s.HandleJob(ctx, payload))
	require.NoError(t, s.HandleJob(ctx, payload))
	failed, err := s.Get(ctx, actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "unknown", failed.State)
	require.Equal(t, "unknown", failed.BillingState)
	require.Nil(t, failed.CostMicrousd)
	require.Equal(t, 1, direct.calls)
	require.Equal(t, 0, fal.calls)
}

func TestOpenAIImageKeepsExistingFalReceiptOnSwitch(t *testing.T) {
	s, fal, _, actor := testImageService(t)
	ctx := t.Context()
	run, err := s.Create(ctx, actor, "legacy-fal", imageRequest())
	require.NoError(t, err)
	require.ErrorIs(t, s.HandleJob(ctx, runPayload(run.ID)), ErrPending)
	direct := &directImages{}
	s.SetOpenAI(direct)
	charge := int64(752)
	fal.charge = &charge
	require.NoError(t, s.HandleJob(ctx, runPayload(run.ID)))
	done, err := s.Get(ctx, actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "completed", done.State)
	require.Equal(t, charge, *done.CostMicrousd)
	require.Equal(t, 1, fal.calls)
	require.Equal(t, 0, direct.calls)
}

type interruptAfterStaging struct{ mediastore.BlobStorage }

func (s interruptAfterStaging) Save(ctx context.Context, key string, reader io.Reader) (string, error) {
	_, err := s.BlobStorage.Save(ctx, key, reader)
	if err != nil {
		return "", err
	}
	panic("worker stopped")
}

func TestOpenAIImageResumesBeforeReceiptCommit(t *testing.T) {
	s, fal, importer, actor := testImageService(t)
	ctx := t.Context()
	storage := s.storage
	s.storage = interruptAfterStaging{storage}
	cost := int64(4000)
	direct := &directImages{result: ai.ImageResponse{Content: fal.content, RequestID: "req_staged", CostMicrousd: &cost}}
	s.SetOpenAI(direct)
	run, err := s.Create(ctx, actor, "openai-staged", imageRequest())
	require.NoError(t, err)
	payload := runPayload(run.ID)
	require.PanicsWithValue(t, "worker stopped", func() { _ = s.HandleJob(ctx, payload) })
	restarted := New(s.db, nil, storage, importer)
	require.NoError(t, restarted.HandleJob(ctx, payload))
	calls, err := aiusage.NewService(s.db).List(ctx, "ws", "user")
	require.NoError(t, err)
	require.Len(t, calls, 1)
	require.Equal(t, "completed", calls[0].State)
	require.Equal(t, "req_staged", calls[0].ProviderRequestID)
	require.Equal(t, &cost, calls[0].CostMicrousd)
	require.Equal(t, 1, direct.calls)
	require.Equal(t, 1, importer.calls)
}

func TestOpenAIImageChargesSurviveInvalidPixels(t *testing.T) {
	s, _, importer, actor := testImageService(t)
	ctx := t.Context()
	cost := int64(3214)
	direct := &directImages{result: ai.ImageResponse{Content: []byte("broken"), CostMicrousd: &cost}}
	s.SetOpenAI(direct)
	run, err := s.Create(ctx, actor, "openai-invalid", imageRequest())
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(ctx, runPayload(run.ID)))
	failed, err := s.Get(ctx, actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "failed", failed.State)
	require.Equal(t, "estimated", failed.BillingState)
	require.Equal(t, &cost, failed.CostMicrousd)
	require.Zero(t, importer.calls)
	require.Equal(t, 1, direct.calls)
}

func TestOpenAIBusyImportKeepsPaidResult(t *testing.T) {
	s, fal, importer, actor := testImageService(t)
	ctx := t.Context()
	cost := int64(123)
	direct := &directImages{result: ai.ImageResponse{Content: fal.content, RequestID: "req_busy", CostMicrousd: &cost}}
	s.SetOpenAI(direct)
	run, err := s.Create(ctx, actor, "openai-busy", imageRequest())
	require.NoError(t, err)
	payload := runPayload(run.ID)
	_, release, err := inflight.WithUploadBuffer(ctx, actor.UserID, 100<<20)
	require.NoError(t, err)
	defer release()
	require.ErrorIs(t, s.HandleJob(ctx, payload), ErrPending)
	require.Equal(t, 1, direct.calls)
	require.Zero(t, importer.calls)
	pending, err := s.Get(ctx, actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "saving", pending.State)
	require.Equal(t, &cost, pending.CostMicrousd)
	release()
	require.NoError(t, s.HandleJob(ctx, payload))
	require.Equal(t, 1, direct.calls)
	require.Equal(t, 1, importer.calls)
}
