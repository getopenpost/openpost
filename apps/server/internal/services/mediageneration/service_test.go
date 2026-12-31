package mediageneration

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const goodKey = "workspace-key"

// provider stands in for the API. Its models and prices are made up.
type provider struct {
	key            string // goodKey when empty
	lists, uploads int
	listError      error
	submitError    error
	jobError       error
	downloadError  error
	downloads      []string
	onDownload     func(url string)
	submitted      map[string]ai.MediaRequest
	job            ai.MediaJob
	serverKey      string
	keys           []string
}

func (p *provider) accepted() string { return cmp.Or(p.key, goodKey) }

func (p *provider) MediaModels(context.Context) ([]ai.GenerationModel, error) {
	p.lists++
	if p.listError != nil {
		return nil, p.listError
	}
	modes := func() []ai.GenerationMode {
		return []ai.GenerationMode{
			{ID: "write", Label: "From text"},
			{ID: "mix", Label: "From pictures", Inputs: []ai.GenerationInput{{Name: "pictures", Type: "image", List: true, Required: true}, {Name: "sound", Type: "audio"}}},
		}
	}
	return []ai.GenerationModel{
		{ID: "sample-video", Name: "Sample Video", Type: "video", Modes: modes()},
		{ID: "sample-image", Name: "Sample Image", Type: "image", Modes: modes()},
	}, nil
}

func (p *provider) CheckMediaKey(_ context.Context, key string) error {
	if key != p.accepted() {
		return ai.ErrMediaKey
	}
	return nil
}
func (p *provider) EstimateMedia(context.Context, string, ai.MediaRequest) (int64, error) {
	return 120000, nil
}
func (p *provider) UploadMedia(_ context.Context, _, contentType string, _ int64, body io.Reader) (string, error) {
	p.uploads++
	content, err := io.ReadAll(body)
	return "https://files.test/" + contentType + "/" + string(content), err
}
func (p *provider) SubmitMedia(_ context.Context, key, id string, request ai.MediaRequest) (ai.MediaJob, error) {
	if key != p.accepted() && key != p.serverKey {
		return ai.MediaJob{}, ai.ErrMediaKey
	}
	p.keys = append(p.keys, key)
	if p.submitted == nil {
		p.submitted = map[string]ai.MediaRequest{}
	}
	p.submitted[id] = request
	return ai.MediaJob{ID: "job-" + id, State: ai.MediaJobRunning}, p.submitError
}
func (p *provider) MediaJob(_ context.Context, key, _ string) (ai.MediaJob, error) {
	p.keys = append(p.keys, key)
	return p.job, p.jobError
}
func (p *provider) DownloadMedia(ctx context.Context, output ai.MediaOutput, _ int64) (io.ReadCloser, error) {
	p.downloads = append(p.downloads, output.URL)
	if p.onDownload != nil {
		p.onDownload(output.URL)
	}
	if ctx.Err() != nil {
		return nil, ai.ErrMediaUnavailable
	}
	return io.NopCloser(strings.NewReader("file")), p.downloadError
}

type importer struct {
	db    *bun.DB
	saved []MediaImport
}

func (i *importer) ImportGeneratedMedia(ctx context.Context, input MediaImport) (string, error) {
	id := "result-" + string(rune('a'+input.Position))
	if saved, err := i.db.NewSelect().Model((*models.MediaAttachment)(nil)).Where("id = ?", id).Exists(ctx); err != nil || saved {
		return id, err
	}
	content, _, err := input.Open(ctx)
	if err != nil {
		return "", err
	}
	defer content.Close()
	i.saved = append(i.saved, input)
	_, err = i.db.NewInsert().Model(&models.MediaAttachment{ID: id, WorkspaceID: input.WorkspaceID, FilePath: id, FileHash: id, MimeType: input.ContentType, AssetKind: "library", ProcessingStatus: "ready"}).On("CONFLICT DO NOTHING").Exec(ctx)
	return id, err
}

type notices []notifications.AIWorkFacts

func (n *notices) RecordAIWork(_ context.Context, _ bun.IDB, facts notifications.AIWorkFacts) {
	*n = append(*n, facts)
}

type fixture struct {
	*Service
	provider *provider
	importer *importer
	notices  *notices
	admin    workspaceaccess.ActorFacts
}

func setup(t *testing.T) fixture {
	t.Helper()
	db := testdb.New(t)
	member := func(user, workspace, role string) *models.WorkspaceMember {
		return &models.WorkspaceMember{UserID: user, WorkspaceID: workspace, Role: role, Status: models.WorkspaceMemberStatusActive}
	}
	for _, row := range []any{
		&models.Organization{ID: "org", Name: "Org"},
		&models.User{ID: "admin", Email: "admin@example.test"}, &models.User{ID: "editor", Email: "editor@example.test"}, &models.User{ID: "viewer", Email: "viewer@example.test"},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Workspace"}, &models.Workspace{ID: "other", OrganizationID: "org", Name: "Other"},
		member("admin", "ws", models.WorkspaceRoleAdmin), member("editor", "ws", models.WorkspaceRoleEditor), member("viewer", "ws", models.WorkspaceRoleViewer),
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	storage := mediastore.NewLocalStorage(t.TempDir(), "/media")
	f := fixture{provider: &provider{}, importer: &importer{db: db}, notices: &notices{}, admin: workspaceaccess.ActorFacts{UserID: "admin", SessionID: "session"}}
	f.Service = New(db, []Provider{{MediaProvider: f.provider, ID: "sample", Name: "Sample", KeysURL: "https://sample.test/keys"}}, crypto.NewTokenEncryptor("test-encryption-key-of-32-bytes!!"), storage, f.importer)
	f.SetNotifier(f.notices)
	return f
}

func (f fixture) connect(t *testing.T) {
	t.Helper()
	require.NoError(t, f.Connect(t.Context(), f.admin, "ws", "", goodKey))
}

func (f fixture) media(t *testing.T, id, workspace, mime string) {
	t.Helper()
	path, err := f.storage.Save(t.Context(), id, bytes.NewReader([]byte(id)))
	require.NoError(t, err)
	_, err = f.db.NewInsert().Model(&models.MediaAttachment{ID: id, WorkspaceID: workspace, FilePath: path, MimeType: mime, OriginalFilename: id, FileHash: id, Size: int64(len(id)), AssetKind: "library", ProcessingStatus: "ready"}).Exec(t.Context())
	require.NoError(t, err)
}

func request() MediaGenerationRequest {
	return MediaGenerationRequest{WorkspaceID: "ws", Model: "sample-video", Mode: "write", Prompt: " A paper boat ", Options: map[string]any{"length": 4.0}}
}

func payload(id string) string {
	encoded, _ := json.Marshal(map[string]string{"run_id": id})
	return string(encoded)
}

func (f fixture) pending(t *testing.T, id string) {
	t.Helper()
	after, waiting := IsPending(f.HandleJob(t.Context(), payload(id)))
	require.True(t, waiting)
	require.Positive(t, after)
}

func TestGenerationSurvivesInterruptionsAndIsPaidForOnce(t *testing.T) {
	f := setup(t)
	f.connect(t)
	run, err := f.Create(t.Context(), f.admin, "submission-1", request())
	require.NoError(t, err)
	require.Equal(t, StateQueued, run.State)
	require.Equal(t, "Sample Video", run.ModelName)
	again, err := f.Create(t.Context(), f.admin, "submission-1", request())
	require.NoError(t, err)
	require.Equal(t, run.ID, again.ID)
	changed := request()
	changed.Prompt = "Different"
	_, err = f.Create(t.Context(), f.admin, "submission-1", changed)
	require.ErrorIs(t, err, ErrConflict)
	jobs, err := f.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeMediaGeneration).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, jobs)

	// The answer to the first submission is lost, so the same ID goes out again.
	f.provider.submitError = ai.ErrMediaUnavailable
	f.pending(t, run.ID)
	f.provider.submitError = nil
	f.pending(t, run.ID)
	require.Len(t, f.provider.submitted, 1)
	require.Equal(t, ai.MediaRequest{Model: "sample-video", Mode: "write", Prompt: "A paper boat", Options: map[string]any{"length": 4.0}}, f.provider.submitted[run.ID])

	f.provider.jobError = ai.ErrMediaUnavailable
	f.pending(t, run.ID)
	cost := int64(98765)
	f.provider.jobError, f.provider.job = nil, ai.MediaJob{ID: "job", State: ai.MediaJobSucceeded, CostMicrousd: &cost, Outputs: []ai.MediaOutput{{URL: "a", ContentType: "video/mp4"}, {URL: "b", ContentType: "application/x-subrip"}, {URL: "c", ContentType: "audio/wav"}}}
	f.provider.downloadError = ai.ErrMediaUnavailable
	f.pending(t, run.ID)
	saving, err := f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSaving, saving.State)
	require.Equal(t, messageSaving, saving.ErrorMessage)
	f.provider.downloadError = nil
	require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
	require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)), "a finished run does nothing more")

	done, err := f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, StateCompleted, done.State)
	require.Empty(t, done.ErrorMessage)
	require.Equal(t, []string{"result-a", "result-c"}, done.ResultMediaIDs, "files Media cannot hold are left out")
	require.Equal(t, cost, *done.CostMicrousd)
	require.Equal(t, "A paper boat.mp4", f.importer.saved[0].Filename)
	require.Len(t, *f.notices, 1)
	require.False(t, (*f.notices)[0].Failed)

	list, err := f.List(t.Context(), f.admin, "ws")
	require.NoError(t, err)
	require.Len(t, list, 1)
	editor := workspaceaccess.ActorFacts{UserID: "editor", SessionID: "session-2"}
	_, err = f.Get(t.Context(), editor, run.ID)
	require.ErrorIs(t, err, ErrNotFound)
}

func TestSavingGoesOnWhereAnAttemptRanOutOfTime(t *testing.T) {
	f := setup(t)
	f.connect(t)
	run, err := f.Create(t.Context(), f.admin, "submission-1", request())
	require.NoError(t, err)
	f.pending(t, run.ID)
	f.provider.job = ai.MediaJob{ID: "job", State: ai.MediaJobSucceeded, Outputs: []ai.MediaOutput{{URL: "a", ContentType: "video/mp4"}, {URL: "b", ContentType: "video/mp4"}}}
	attempt, stop := context.WithCancel(t.Context())
	defer stop()
	f.provider.onDownload = func(url string) {
		if url == "b" {
			stop()
		}
	}
	_, waiting := IsPending(f.HandleJob(attempt, payload(run.ID)))
	require.True(t, waiting, "a stopped transfer does not use up an attempt")
	saving, err := f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, messageSaving, saving.ErrorMessage)

	f.provider.onDownload = nil
	require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
	done, err := f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, []string{"result-a", "result-b"}, done.ResultMediaIDs)
	require.Equal(t, []string{"a", "b", "b"}, f.provider.downloads, "a saved file is not downloaded again")
}

func TestGenerationShowsWhatTheProviderSays(t *testing.T) {
	f := setup(t)
	f.connect(t)
	end := func(key string) MediaGenerationRun {
		run, err := f.Create(t.Context(), f.admin, key, request())
		require.NoError(t, err)
		require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
		run, err = f.Get(t.Context(), f.admin, run.ID)
		require.NoError(t, err)
		require.Equal(t, StateFailed, run.State)
		return run
	}
	f.provider.submitError = &ai.MediaRefused{Message: "length must be at most 9."}
	require.Equal(t, "length must be at most 9.", end("submission-1").ErrorMessage)
	f.provider.submitError = ai.ErrMediaKey
	require.Equal(t, messageKey, end("submission-2").ErrorMessage)

	f.provider.submitError = nil
	run, err := f.Create(t.Context(), f.admin, "submission-3", request())
	require.NoError(t, err)
	f.pending(t, run.ID)
	f.provider.job = ai.MediaJob{ID: "job", State: ai.MediaJobFailed, Message: "The picture is too small."}
	require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
	run, err = f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, "The picture is too small.", run.ErrorMessage)
	require.Nil(t, run.CostMicrousd)
	require.True(t, (*f.notices)[2].Failed)
}

func TestGenerationGivesUpWhenTheProviderStaysSilent(t *testing.T) {
	f := setup(t)
	f.connect(t)
	run, err := f.Create(t.Context(), f.admin, "submission-1", request())
	require.NoError(t, err)
	_, err = f.db.NewUpdate().Model((*record)(nil)).Set("created_at = ?", time.Now().Add(-2*submitWindow)).Where("id = ?", run.ID).Exec(t.Context())
	require.NoError(t, err)
	f.provider.submitError = ai.ErrMediaUnavailable
	require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
	run, err = f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, messageNoAnswer, run.ErrorMessage)
}

func TestGenerationThatNeverFinishesEnds(t *testing.T) {
	f := setup(t)
	const serverKey = "server-key"
	f.sources[0].ServerKey, f.provider.serverKey = serverKey, serverKey
	run, err := f.Create(t.Context(), f.admin, "submission-1", request())
	require.NoError(t, err)
	f.pending(t, run.ID)
	f.provider.job = ai.MediaJob{ID: "job", State: ai.MediaJobRunning}
	f.pending(t, run.ID)
	_, err = f.db.NewUpdate().Model((*record)(nil)).Set("created_at = ?", time.Now().Add(-2*resultWindow)).Where("id = ?", run.ID).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
	run, err = f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, messageNotFinished, run.ErrorMessage)
	require.Nil(t, f.cost(t, run.ID), "the provider may still charge for it")
}

func TestGenerationSendsEachInputFileOnce(t *testing.T) {
	f := setup(t)
	f.connect(t)
	f.media(t, "one", "ws", "image/png")
	f.media(t, "two", "ws", "image/png")
	f.media(t, "voice", "ws", "audio/mpeg")
	f.media(t, "foreign", "other", "image/png")
	f.media(t, "notes", "ws", "text/vtt")
	mix := request()
	mix.Mode, mix.Inputs = "mix", map[string][]string{"pictures": {"one"}, "sound": {"voice"}, "unused": {}}
	cost, err := f.Estimate(t.Context(), f.admin, mix)
	require.NoError(t, err)
	require.EqualValues(t, 120000, cost)
	run, err := f.Create(t.Context(), f.admin, "submission-1", mix)
	require.NoError(t, err)
	f.pending(t, run.ID)
	require.Equal(t, 2, f.provider.uploads, "the price check already sent both files")
	require.Equal(t, map[string]any{"pictures": []string{"https://files.test/image/png/one"}, "sound": "https://files.test/audio/mpeg/voice"}, f.provider.submitted[run.ID].Inputs)

	var refused *InputError
	for _, id := range []string{"foreign", "missing", "notes"} {
		mix.Inputs = map[string][]string{"pictures": {id}}
		_, err = f.Create(t.Context(), f.admin, "submission-"+id, mix)
		require.ErrorAs(t, err, &refused, id)
		_, err = f.Estimate(t.Context(), f.admin, mix)
		require.ErrorAs(t, err, &refused, id)
	}

	require.NoError(t, f.Connect(t.Context(), f.admin, "ws", "", goodKey))
	mix.Inputs = map[string][]string{"pictures": {"one"}}
	_, err = f.Estimate(t.Context(), f.admin, mix)
	require.NoError(t, err)
	require.Equal(t, 3, f.provider.uploads, "a new key gets its own copies")
}

func TestOnlyAdminsInABrowserManageTheKey(t *testing.T) {
	f := setup(t)
	editor := workspaceaccess.ActorFacts{UserID: "editor", SessionID: "session-2"}
	token := workspaceaccess.ActorFacts{UserID: "admin", TokenID: "token"}
	require.ErrorIs(t, f.Connect(t.Context(), editor, "ws", "", goodKey), ErrForbidden)
	require.ErrorIs(t, f.Connect(t.Context(), token, "ws", "", goodKey), ErrForbidden)
	require.ErrorIs(t, f.Connect(t.Context(), f.admin, "ws", "", "wrong"), ai.ErrMediaKey)
	_, err := f.Create(t.Context(), editor, "submission-1", request())
	require.ErrorIs(t, err, ErrNotConnected)

	f.connect(t)
	var row connection
	require.NoError(t, f.db.NewSelect().Model(&row).Scan(t.Context()))
	require.NotContains(t, string(row.CredentialEncrypted), goodKey)
	state, err := f.Connection(t.Context(), editor, "ws")
	require.NoError(t, err)
	offered := []GenerationProvider{{ID: "sample", Name: "Sample", KeysURL: "https://sample.test/keys"}}
	require.Equal(t, GenerationConnection{Configured: true, WorkspaceKey: true, Provider: "sample", Providers: offered}, state)
	state, err = f.Connection(t.Context(), f.admin, "ws")
	require.NoError(t, err)
	require.Equal(t, GenerationConnection{Configured: true, WorkspaceKey: true, Provider: "sample", Providers: offered, CanManage: true}, state)

	run, err := f.Create(t.Context(), editor, "submission-1", request())
	require.NoError(t, err)
	viewer := workspaceaccess.ActorFacts{UserID: "viewer", SessionID: "session-3"}
	_, err = f.Create(t.Context(), viewer, "submission-1", request())
	require.ErrorIs(t, err, ErrAccess)
	_, err = f.Estimate(t.Context(), viewer, request())
	require.ErrorIs(t, err, ErrAccess)
	_, err = f.List(t.Context(), editor, "other")
	require.ErrorIs(t, err, ErrAccess)

	require.ErrorIs(t, f.Disconnect(t.Context(), editor, "ws"), ErrForbidden)
	require.NoError(t, f.Disconnect(t.Context(), f.admin, "ws"))
	require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
	run, err = f.Get(t.Context(), editor, run.ID)
	require.NoError(t, err)
	require.Equal(t, messageKey, run.ErrorMessage)
}

func (f fixture) spend(t *testing.T) []aiusage.EditorCall {
	t.Helper()
	calls, err := aiusage.NewService(f.db).List(t.Context(), "ws", "admin")
	require.NoError(t, err)
	return calls
}

// cost is what the ledger holds for a failed run.
func (f fixture) cost(t *testing.T, runID string) *int64 {
	t.Helper()
	var calls []aiusage.EditorCall
	require.NoError(t, f.db.NewSelect().Model(&calls).Where("run_id = ?", "media:"+runID).Scan(t.Context()))
	require.Len(t, calls, 1)
	require.Equal(t, StateFailed, calls[0].State)
	return calls[0].CostMicrousd
}

func TestServerKeyServesWorkspacesWithoutTheirOwn(t *testing.T) {
	f := setup(t)
	const serverKey = "server-key"
	f.sources[0].ServerKey, f.provider.serverKey = serverKey, serverKey
	state, err := f.Connection(t.Context(), f.admin, "ws")
	require.NoError(t, err)
	require.True(t, state.Configured)
	require.True(t, state.ServerKey)
	require.False(t, state.WorkspaceKey)
	paidByServer, err := f.Create(t.Context(), f.admin, "submission-1", request())
	require.NoError(t, err)
	f.pending(t, paidByServer.ID)

	// The Workspace adds its own key while the server's job is running.
	f.connect(t)
	paidByWorkspace, err := f.Create(t.Context(), f.admin, "submission-2", request())
	require.NoError(t, err)
	f.pending(t, paidByWorkspace.ID)
	require.Equal(t, []string{serverKey, goodKey}, f.provider.keys)
	cost := int64(700000)
	f.provider.job = ai.MediaJob{ID: "job", State: ai.MediaJobSucceeded, CostMicrousd: &cost, Outputs: []ai.MediaOutput{{URL: "a", ContentType: "video/mp4"}}}
	for _, run := range []MediaGenerationRun{paidByServer, paidByWorkspace} {
		require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
	}
	require.Equal(t, []string{serverKey, goodKey, serverKey, goodKey}, f.provider.keys, "a job stays with the account that started it")

	calls := f.spend(t)
	require.Len(t, calls, 1, "the instance pays only for its own key")
	require.Equal(t, "sample", calls[0].Provider)
	require.Equal(t, "sample-video", calls[0].Model)
	require.Equal(t, StateCompleted, calls[0].State)
	require.Equal(t, cost, *calls[0].CostMicrousd)

	require.NoError(t, f.Disconnect(t.Context(), f.admin, "ws"))
	account, err := f.ImageAccount(t.Context(), "ws", "sample")
	require.NoError(t, err)
	require.Equal(t, ai.MediaAccount{Provider: "sample", ServerKey: true}, account)
	f.provider.submitError = &ai.MediaRefused{Message: "Not enough credit."}
	refused, err := f.Create(t.Context(), f.admin, "submission-3", request())
	require.NoError(t, err)
	require.NoError(t, f.HandleJob(t.Context(), payload(refused.ID)))
	require.Zero(t, *f.cost(t, refused.ID), "a refused request costs nothing")

	f.provider.submitError = ai.ErrMediaUnavailable
	unanswered, err := f.Create(t.Context(), f.admin, "submission-5", request())
	require.NoError(t, err)
	f.pending(t, unanswered.ID)
	f.provider.submitError = &ai.MediaRefused{Message: "Not enough credit."}
	require.NoError(t, f.HandleJob(t.Context(), payload(unanswered.ID)))
	require.Nil(t, f.cost(t, unanswered.ID), "the first attempt may have been paid for")

	f.provider.submitError = nil
	stranded, err := f.Create(t.Context(), f.admin, "submission-4", request())
	require.NoError(t, err)
	f.sources[0].ServerKey = ""
	require.NoError(t, f.HandleJob(t.Context(), payload(stranded.ID)))
	stranded, err = f.Get(t.Context(), f.admin, stranded.ID)
	require.NoError(t, err)
	require.Equal(t, messageKey, stranded.ErrorMessage)
}

func TestWorkspaceChoosesAmongProviders(t *testing.T) {
	f := setup(t)
	second := &provider{key: "second-key"}
	f.sources = newSources([]Provider{f.sources[0].Provider, {MediaProvider: second, ID: "second", Name: "Second"}})
	require.ErrorIs(t, f.Connect(t.Context(), f.admin, "ws", "second", goodKey), ai.ErrMediaKey, "a key is checked with its own provider")
	require.ErrorIs(t, f.Connect(t.Context(), f.admin, "ws", "elsewhere", goodKey), ErrInvalid)
	require.NoError(t, f.Connect(t.Context(), f.admin, "ws", "second", "second-key"))
	state, err := f.Connection(t.Context(), f.admin, "ws")
	require.NoError(t, err)
	require.Equal(t, "second", state.Provider)
	require.Len(t, state.Providers, 2)
	_, err = f.Models(t.Context(), f.admin, "ws")
	require.NoError(t, err)
	require.Equal(t, []int{0, 1}, []int{f.provider.lists, second.lists})
	run, err := f.Create(t.Context(), f.admin, "submission-1", request())
	require.NoError(t, err)
	f.pending(t, run.ID)
	require.Empty(t, f.provider.submitted)
	require.Contains(t, second.submitted, run.ID)

	// Another provider cannot continue this one's job.
	f.connect(t)
	require.NoError(t, f.HandleJob(t.Context(), payload(run.ID)))
	run, err = f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, messageKey, run.ErrorMessage)
	require.Empty(t, f.provider.keys)
	_, err = f.ImageAccount(t.Context(), "ws", "elsewhere")
	require.ErrorIs(t, err, ai.ErrMediaKey)
}

func TestExhaustedJobEndsItsRun(t *testing.T) {
	f := setup(t)
	f.connect(t)
	run, err := f.Create(t.Context(), f.admin, "submission-1", request())
	require.NoError(t, err)
	for range 2 {
		require.NoError(t, f.db.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error {
			return f.MarkTerminalJobFailure(ctx, tx, payload(run.ID))
		}))
	}
	run, err = f.Get(t.Context(), f.admin, run.ID)
	require.NoError(t, err)
	require.Equal(t, StateFailed, run.State)
	require.Len(t, *f.notices, 1)
	require.NoError(t, f.MarkTerminalJobFailure(t.Context(), f.db, payload("gone")))
}

func TestModelListIsReusedAndOutlivesAnOutage(t *testing.T) {
	f := setup(t)
	_, err := f.Models(t.Context(), f.admin, "ws")
	require.ErrorIs(t, err, ErrNotConnected)
	f.connect(t)
	for range 3 {
		models, err := f.Models(t.Context(), f.admin, "ws")
		require.NoError(t, err)
		require.NotNil(t, models[0].Modes[0].Inputs)
	}
	require.Equal(t, 1, f.provider.lists)
	f.provider.listError = ai.ErrMediaUnavailable
	f.sources[0].catalog.due = time.Time{}
	models, err := f.Models(t.Context(), f.admin, "ws")
	require.NoError(t, err)
	require.Len(t, models, 2)

	fresh := setup(t)
	fresh.connect(t)
	fresh.provider.listError = ai.ErrMediaUnavailable
	_, err = fresh.Models(t.Context(), fresh.admin, "ws")
	require.ErrorIs(t, err, ai.ErrMediaUnavailable)
}

func TestImagesFillTheModelsOwnInput(t *testing.T) {
	f := setup(t)
	account, err := f.ImageAccount(t.Context(), "ws", "sample")
	require.NoError(t, err)
	_, err = f.OpenImages(t.Context(), "ws", account)
	require.ErrorIs(t, err, ai.ErrMediaKey)
	f.connect(t)
	images, err := f.OpenImages(t.Context(), "ws", account)
	require.NoError(t, err)
	id, err := images.SubmitImage(t.Context(), ai.ImageRequest{Model: "sample-image", Mode: "mix", Prompt: "Blue", RequestID: "image-run", Source: []byte("pixels")})
	require.NoError(t, err)
	require.Equal(t, map[string]any{"pictures": []string{"https://files.test/image/png/pixels"}}, f.provider.submitted["image-run"].Inputs)
	var refused *ai.MediaRefused
	_, err = images.SubmitImage(t.Context(), ai.ImageRequest{Model: "sample-image", Mode: "write", Prompt: "Blue", RequestID: "no-input", Source: []byte("pixels")})
	require.ErrorAs(t, err, &refused, "a source is never dropped")
	require.Equal(t, 1, f.provider.uploads)
	require.NotContains(t, f.provider.submitted, "no-input")
	_, err = images.SubmitImage(t.Context(), ai.ImageRequest{Model: "sample-video", Mode: "write", Prompt: "Blue", RequestID: "a-video"})
	require.ErrorAs(t, err, &refused, "the Image Editor cannot use a video")
	require.NotContains(t, f.provider.submitted, "a-video")
	f.provider.job = ai.MediaJob{ID: id, State: ai.MediaJobFailed, Message: "Try another prompt."}
	status, err := images.ImageStatus(t.Context(), "", id)
	require.NoError(t, err)
	require.Equal(t, ai.ImageStatus{State: "completed", Failed: true, Message: "Try another prompt."}, status)
	cost, err := images.ImageCost(t.Context(), "", id)
	require.NoError(t, err)
	require.Zero(t, *cost)
	f.provider.job = ai.MediaJob{ID: id, State: ai.MediaJobSucceeded, Outputs: []ai.MediaOutput{{URL: "a", ContentType: "image/png"}}}
	content, err := images.ImageResult(t.Context(), "", id)
	require.NoError(t, err)
	require.Equal(t, "file", string(content))
}

func TestFilenamesStartWithThePrompt(t *testing.T) {
	require.Equal(t, "A boat on water.mp4", filename("A boat/on\nwater.", "Model", 0, "video/mp4"))
	require.Equal(t, "Model 2.jpg", filename("", "Model", 1, "image/jpeg; charset=x"))
	require.Equal(t, strings.Repeat("ã", 60)+".wav", filename(strings.Repeat("ã", 90), "Model", 0, "audio/wav"))
	require.Equal(t, "generation", filename("..", "Model", 0, "application/new"))
}
