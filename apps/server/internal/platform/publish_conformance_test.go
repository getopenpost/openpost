package platform_test

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/telegram"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// Every network that can publish follows one rule: a write is recorded as
// failed only with proof that nothing went live, and a write whose outcome is
// unknown is never sent a second time. This test runs each registered
// publisher through the durable write fence against a fake provider and breaks
// its irreversible request in every way a provider can.
//
// A network registered without a scenario fails TestEveryPublisherHasAConformanceScenario.

// dropped makes the fake provider close the connection after it received the
// request.
const dropped = -1

type reply struct {
	status int
	body   string
	header http.Header
}

func ok(body string) reply { return reply{status: http.StatusOK, body: body} }

type laterStep struct {
	name  string
	match func(fakeCall) bool
	// separateWrite marks a step that is an irreversible request of its own. Its
	// outcome can stay unknown, and nothing sends the first part again.
	separateWrite bool
	// afterLostAnswer marks a lookup the adapter makes only when the answer to
	// the irreversible request was lost.
	afterLostAnswer bool
	// idNeverKnown marks a post the provider does not list, so its id is gone
	// with the lost answer.
	idNeverKnown bool
}

// publishScenario is one format of one network. Fixtures follow the provider's
// documented protocol, never the adapter's own helpers.
type publishScenario struct {
	// registration is the "provider:mode" key in the registry.
	registration, format string
	token, account       string
	request              platform.PublishRequest
	media                func() []platform.UploadMediaRequest

	// irreversible recognises the request that can put the post live.
	irreversible func(fakeCall) bool
	// accepted is the provider's success answer, and noID the same answer
	// without the identifier of the post.
	accepted, noID reply
	// id must be stored after an accepted answer.
	id string
	// respond answers every other request. live reports whether the post exists.
	respond func(call fakeCall, live bool) (reply, bool)

	// key returns the idempotency or client-chosen key that lets the provider
	// recognise a repeated request.
	key func(fakeCall) string
	// provesAbsent recognises a read whose "not there" answer allows one more
	// request.
	provesAbsent func(fakeCall) bool
	// unknownWhenLimited marks calls where a rate limit answer does not prove
	// that nothing went live.
	unknownWhenLimited bool
	later              []laterStep
	// uploadedBefore marks networks whose only irreversible request, the file
	// upload, happens before the write fence opens. Publishing only reads.
	uploadedBefore bool
	// standalone marks a message that follows another one without answering it.
	standalone bool
}

func conformanceScenarios() []publishScenario {
	var scenarios []publishScenario
	for _, group := range [][]publishScenario{
		microblogScenarios(), communityScenarios(), chatScenarios(), metaScenarios(), videoAndBusinessScenarios(),
	} {
		scenarios = append(scenarios, group...)
	}
	return scenarios
}

func TestEveryPublisherHasAConformanceScenario(t *testing.T) {
	covered := map[string]bool{}
	for _, scenario := range conformanceScenarios() {
		covered[scenario.registration] = true
	}
	registered := platform.PublisherRegistrationsForTest()
	require.NotEmpty(t, registered)
	for _, registration := range registered {
		require.True(t, covered[registration], "%s can publish but has no scenario in the publish_conformance tests", registration)
		delete(covered, registration)
	}
	require.Empty(t, covered, "scenarios for publishers that are not registered")
}

// TakesReplies decides before anything is queued, so it has to name exactly the
// networks whose publisher can send a reply.
func TestRepliesAreOfferedWhereThePublisherSendsThem(t *testing.T) {
	sends := map[string]bool{}
	for _, scenario := range conformanceScenarios() {
		sends[scenario.registration] = sends[scenario.registration] || scenario.request.ReplyToID != ""
	}
	require.NotEmpty(t, sends)
	for registration, reply := range sends {
		provider, _, _ := strings.Cut(registration, ":")
		require.Equal(t, reply, capabilities.TakesReplies(models.SocialAccount{Platform: provider}, true), registration)
	}
	// Instagram has no way to add to our own post, only to a comment.
	require.False(t, capabilities.TakesReplies(models.SocialAccount{Platform: "instagram"}, false))
	require.True(t, capabilities.TakesReplies(models.SocialAccount{Platform: "threads"}, false))
	// The same network through Zernio only publishes posts.
	require.False(t, capabilities.TakesReplies(models.SocialAccount{Platform: "threads", PublishingConnectionID: "connection-1"}, true))
}

func TestEveryPublisherFollowsTheWriteOutcomeRule(t *testing.T) {
	db := testdb.New(t)
	for _, scenario := range conformanceScenarios() {
		t.Run(strings.ReplaceAll(scenario.registration, ":", "_")+"/"+scenario.format, func(t *testing.T) {
			scenario.run(t, db)
		})
	}
}

func (s publishScenario) run(t *testing.T, db *bun.DB) {
	require.NotEmpty(t, s.id)
	if !t.Run("accepted", func(t *testing.T) { s.checkAccepted(t, db) }) {
		// Faults prove nothing about a network whose normal path is broken.
		return
	}
	for _, step := range s.later {
		t.Run("later "+step.name, func(t *testing.T) { s.checkLaterStep(t, db, step) })
	}
	if s.uploadedBefore {
		return
	}
	for _, fault := range []struct {
		name  string
		reply reply
	}{
		{"500", reply{status: 500, body: `{"message":"Internal error"}`}},
		{"503", reply{status: 503, body: `upstream connect error`}},
		{"408", reply{status: 408}},
		{"dropped", reply{status: dropped}},
		{"garbage", ok(`<html>gateway</html>`)},
		{"no id", s.noID},
	} {
		for _, live := range []bool{true, false} {
			world := " and absent"
			if live {
				world = " but live"
			}
			t.Run(fault.name+world, func(t *testing.T) { s.checkUnknown(t, db, fault.reply, live) })
		}
	}
	t.Run("422", func(t *testing.T) { s.checkRefused(t, db) })
	t.Run("429", func(t *testing.T) { s.checkLimited(t, db) })
	t.Run("not wanted and absent", func(t *testing.T) { s.checkNotWanted(t, db, false) })
	t.Run("not wanted but live", func(t *testing.T) { s.checkNotWanted(t, db, true) })
}

// conformanceRun is one logical publish with its own fake provider.
type conformanceRun struct {
	*writeRun
	s    publishScenario
	live bool
	// answer replaces the answer to the next irreversible request, and arrives
	// tells whether the post goes live all the same.
	answer  *reply
	arrives bool
	// fault answers other requests once the irreversible one was received.
	fault func(fakeCall) (reply, bool)
	// absent holds the calls whose answer proved that the post does not exist.
	absent map[int]bool
	// unwanted says that whoever asked for the post has stopped it.
	unwanted bool
	err      error
}

func (s publishScenario) start(t *testing.T, db *bun.DB) *conformanceRun {
	t.Helper()
	provider, mode, _ := strings.Cut(s.registration, ":")
	fingerprint, err := providerwrite.Fingerprint("conformance", s.format)
	require.NoError(t, err)
	// Each case is its own account and post, so one database serves them all.
	id := regexp.MustCompile(`[^a-z0-9]+`).ReplaceAllString(strings.ToLower(t.Name()), "-")
	run := &conformanceRun{s: s, absent: map[int]bool{}, writeRun: &writeRun{
		t: t, db: db, token: s.token, account: s.account, request: s.request,
		input: providerwrite.Input{
			OperationID: "operation-" + id, AuthorizationID: "authorization-" + provider, WorkspaceID: "workspace-1",
			PublicationID: "publication-" + provider, RenditionID: "rendition-" + provider, SocialAccountID: "account-" + provider,
			TargetKey: provider + ":account", Provider: provider, Operation: "publish", PayloadFingerprint: fingerprint,
		},
	}}
	run.fake = &fakeProvider{respond: run.respond}
	client := &http.Client{Transport: run.fake}
	platform.ReplaceHTTPClientForTest(t, client)
	seedConformanceAccount(t, db, run.input)
	run.adapter = conformancePublisher(t, db, client, provider, mode)
	return run
}

func (run *conformanceRun) respond(call fakeCall) (int, string) {
	run.fake.answerHeader = nil
	give := func(r reply) (int, string) {
		run.fake.answerHeader = r.header
		return r.status, r.body
	}
	if run.s.irreversible != nil && run.s.irreversible(call) {
		if run.answer != nil {
			answer := *run.answer
			run.answer = nil
			run.live = run.arrives
			return give(answer)
		}
		run.live = true
		return give(run.s.accepted)
	}
	if run.fault != nil && (run.s.uploadedBefore || len(run.irreversibleCalls()) > 0) {
		if answer, matched := run.fault(call); matched {
			return give(answer)
		}
	}
	if run.s.provesAbsent != nil && run.s.provesAbsent(call) && !run.live {
		run.absent[len(run.fake.calls)-1] = true
	}
	answer, known := run.s.respond(call, run.live)
	if !known {
		run.t.Errorf("unexpected request %s https://%s%s?%s", call.method, call.host, call.path, call.query)
		return http.StatusTeapot, `{}`
	}
	return give(answer)
}

// irreversibleCalls includes the call being answered.
func (run *conformanceRun) irreversibleCalls() []fakeCall {
	var matches []fakeCall
	for _, call := range run.fake.calls {
		if run.s.irreversible(call) {
			matches = append(matches, call)
		}
	}
	return matches
}

// execute runs the operation once more, wired the way the publisher wires an
// adapter, after making any scheduled look due.
func (run *conformanceRun) execute() {
	run.t.Helper()
	run.makeDue()
	media := func() []platform.UploadMediaRequest {
		if run.s.media == nil {
			return nil
		}
		return run.s.media()
	}
	bind := func(control *providerwrite.Control) *platform.PublishRequest {
		request := run.request
		request.WorkspaceID = run.input.WorkspaceID
		request.RenditionID = run.input.RenditionID
		control.BindPublishRequest(&request)
		control.GuardPublishRequest(&request, func(context.Context, bun.IDB) error {
			if run.unwanted {
				return platform.NotSent(errors.New("nobody wants this post any more"))
			}
			return nil
		})
		return &request
	}
	send := func(ctx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
		if files := media(); len(files) > 0 {
			return run.adapter.(platform.DirectMediaPublisher).PublishWithMedia(ctx, run.token, run.account, bind(control), files)
		}
		return run.adapter.Publish(ctx, run.token, run.account, bind(control))
	}
	var resume providerwrite.ResumeFunc
	if resumer, ok := run.adapter.(platform.DirectMediaResumer); ok {
		resume = func(ctx context.Context, control *providerwrite.Control, reference string) (platform.PublishResult, error) {
			return resumer.ResumePublishWithMedia(ctx, run.token, run.account, bind(control), media(), reference)
		}
	} else if resumer, ok := run.adapter.(platform.PublishResumer); ok {
		resume = func(ctx context.Context, control *providerwrite.Control, reference string) (platform.PublishResult, error) {
			return resumer.ResumePublish(ctx, run.token, run.account, bind(control), reference)
		}
	}
	var reconcile providerwrite.ReconcileFunc
	if reconciler, ok := run.adapter.(platform.PublishRequestReconciler); ok {
		reconcile = func(ctx context.Context, reference string) (platform.PublishResult, error) {
			request := run.request
			return reconciler.ReconcilePublishRequest(ctx, run.token, run.account, &request, reference)
		}
	} else if reconciler, ok := run.adapter.(platform.PublishReconciler); ok {
		reconcile = func(ctx context.Context, reference string) (platform.PublishResult, error) {
			return reconciler.ReconcilePublish(ctx, run.token, run.account, reference)
		}
	}
	_, run.err = providerwrite.New(run.db).Execute(run.t.Context(), run.input, send, reconcile, resume)
}

// settle keeps executing until the write is accepted.
func (run *conformanceRun) settle() {
	run.t.Helper()
	for range 5 {
		run.execute()
		if run.attempt().Status == providerwrite.StatusAccepted {
			return
		}
	}
	attempt := run.attempt()
	require.Equal(run.t, providerwrite.StatusAccepted, attempt.Status, "the post is live: %v (state %s)", run.err, attempt.SubmissionState)
}

func (run *conformanceRun) requireKept() {
	run.t.Helper()
	attempt := run.attempt()
	require.Contains(run.t, attempt.ExternalID+" "+attempt.ProviderReference, run.s.id, "the id of the live post is lost")
}

// requireSingleWrite allows a repeated irreversible request only with the same
// provider-recognised key, or after a read proved the post absent.
func (run *conformanceRun) requireSingleWrite() {
	run.t.Helper()
	sent := run.irreversibleCalls()
	require.NotEmpty(run.t, sent, "the irreversible request never happened")
	if len(sent) == 1 {
		return
	}
	if run.s.key != nil {
		first := run.s.key(sent[0])
		require.NotEmpty(run.t, first, "the irreversible request carries no key")
		for _, call := range sent[1:] {
			require.Equal(run.t, first, run.s.key(call), "a repeat must carry the same key")
		}
		return
	}
	absent := false
	writes := 0
	for index, call := range run.fake.calls {
		if run.s.irreversible(call) {
			writes++
			require.True(run.t, writes == 1 || absent, "the irreversible request was sent again without proof")
			absent = false
		}
		absent = absent || run.absent[index]
	}
}

func (s publishScenario) checkAccepted(t *testing.T, db *bun.DB) {
	run := s.start(t, db)
	if s.uploadedBefore {
		run.live = true
	}
	run.settle()
	run.requireKept()
	require.Equal(t, string(platform.PublishSubmissionAccepted), run.attempt().SubmissionState)
	run.execute()
	if s.uploadedBefore {
		require.NotEmpty(t, run.fake.calls)
		for _, call := range run.fake.calls {
			require.Equal(t, http.MethodGet, call.method, "publishing an uploaded video only looks")
		}
		return
	}
	require.Len(t, run.irreversibleCalls(), 1)
	if s.request.ReplyToID != "" {
		named := slices.ContainsFunc(run.fake.calls, func(call fakeCall) bool {
			return call.method != http.MethodGet && strings.Contains(call.path+"?"+call.query+call.body, s.request.ReplyToID)
		})
		require.Equal(t, !s.standalone, named, "a reply has to say which post it answers")
	}
}

func (s publishScenario) checkUnknown(t *testing.T, db *bun.DB, fault reply, live bool) {
	run := s.start(t, db)
	run.arrives, run.answer = live, &fault
	for execution := range 4 {
		run.execute()
		attempt := run.attempt()
		require.NotEqual(t, providerwrite.StatusDefiniteFailure, attempt.Status, "execution %d recorded a failure without proof: %v", execution+1, run.err)
		if execution == 0 {
			require.NotEmpty(t, run.irreversibleCalls(), "the irreversible request never happened: %v", run.err)
		}
	}
	run.requireSingleWrite()
}

// checkNotWanted stops a post while the answer to its first request is lost.
// What is not live stays that way, and what is live is never called a failure.
func (s publishScenario) checkNotWanted(t *testing.T, db *bun.DB, live bool) {
	run := s.start(t, db)
	run.arrives, run.answer = live, &reply{status: http.StatusBadGateway}
	run.execute()
	require.Len(t, run.irreversibleCalls(), 1)
	run.unwanted = true
	for range 3 {
		run.execute()
		require.Len(t, run.irreversibleCalls(), 1, "the post was sent after it had been stopped")
		if live {
			require.NotEqual(t, providerwrite.StatusDefiniteFailure, run.attempt().Status, "the post is live: %v", run.err)
		}
	}
}

func (s publishScenario) checkRefused(t *testing.T, db *bun.DB) {
	run := s.start(t, db)
	run.answer = &reply{status: http.StatusUnprocessableEntity, body: `{"note":"this request cannot be processed"}`}
	run.execute()
	require.Error(t, run.err)
	require.Len(t, run.irreversibleCalls(), 1)
	attempt := run.attempt()
	require.Equal(t, providerwrite.StatusDefiniteFailure, attempt.Status, "a plain refusal proves nothing went live: %v", run.err)
	require.Equal(t, string(platform.PublishSubmissionRejected), attempt.SubmissionState)
}

func (s publishScenario) checkLimited(t *testing.T, db *bun.DB) {
	bodies := []string{`{"message":"Too many requests"}`}
	if s.unknownWhenLimited {
		// Graph answers a limited publish with either body.
		bodies = []string{blockedRateLimitBody, `{"error":{"code":4,"message":"Application request limit reached"}}`}
	}
	for index, body := range bodies {
		t.Run([]string{"first", "second"}[index], func(t *testing.T) {
			run := s.start(t, db)
			run.answer = &reply{status: http.StatusTooManyRequests, body: body}
			run.execute()
			require.Error(t, run.err)
			require.Len(t, run.irreversibleCalls(), 1)
			attempt := run.attempt()
			if s.unknownWhenLimited {
				require.NotEqual(t, providerwrite.StatusDefiniteFailure, attempt.Status, "the post may be live")
				for range 3 {
					run.execute()
					require.NotEqual(t, providerwrite.StatusDefiniteFailure, run.attempt().Status, "the post may be live")
				}
				run.requireSingleWrite()
				return
			}
			require.Equal(t, providerwrite.StatusDefiniteFailure, attempt.Status, "a rate limit proves nothing went live: %v", run.err)
			require.Equal(t, string(platform.PublishRetrySafe), attempt.RetrySafety)
			run.settle()
			require.Len(t, run.irreversibleCalls(), 2, "a rate limited post can be sent again")
		})
	}
}

func (s publishScenario) checkLaterStep(t *testing.T, db *bun.DB, step laterStep) {
	for name, fault := range map[string]reply{
		"401":     {status: 401, body: `{"message":"Unauthorized"}`},
		"403":     {status: 403, body: `{"message":"Forbidden"}`},
		"500":     {status: 500, body: `{"message":"Internal error"}`},
		"dropped": {status: dropped},
	} {
		t.Run(name, func(t *testing.T) {
			run := s.start(t, db)
			if step.afterLostAnswer {
				run.answer, run.arrives = &reply{status: http.StatusBadGateway}, true
			}
			run.live = s.uploadedBefore
			hits := 0
			broken := func(call fakeCall) (reply, bool) {
				if !step.match(call) {
					return reply{}, false
				}
				hits++
				return fault, true
			}
			run.fault = broken
			for range 3 {
				run.execute()
				require.NotEqual(t, providerwrite.StatusDefiniteFailure, run.attempt().Status, "the post is live: %v", run.err)
				if !step.afterLostAnswer && !s.uploadedBefore {
					run.requireKept()
				}
			}
			require.NotZero(t, hits, "the later step never ran")
			run.fault = nil
			if step.separateWrite {
				run.requireSingleWrite()
				return
			}
			run.settle()
			if !step.idNeverKnown {
				run.requireKept()
			}
			if !s.uploadedBefore {
				run.requireSingleWrite()
			}
		})
	}
}

func conformancePublisher(t *testing.T, db *bun.DB, client *http.Client, provider, mode string) platform.Publisher {
	t.Helper()
	if provider == "telegram" {
		// Telegram is the one network whose publisher is a service with stored
		// state instead of an adapter in the registry.
		return telegram.NewService(db, telegram.NewHTTPBotAPI("token", client), "testbot", "secret")
	}
	_, entries, err := platform.BuildAdapterRegistry([]platform.AppConfig{{
		Provider: provider, ConnectionMode: mode,
		ClientID: "client", ClientSecret: "secret", RedirectURI: "https://app.test/callback",
		InstanceURL: "https://social.example", BotToken: "bot", BotUsername: "openpost_bot",
		WebhookSecret: "hook", SnapchatPublicProfileApproved: true,
	}}, platform.RegistryOptions{})
	require.NoError(t, err)
	require.NotEmpty(t, entries)
	publisher, ok := entries[0].Adapter.(platform.Publisher)
	require.True(t, ok)
	return publisher
}

// seedConformanceAccount stores the rows a write belongs to. Cases of one
// network share them.
func seedConformanceAccount(t *testing.T, db *bun.DB, input providerwrite.Input) {
	t.Helper()
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "user-1", Email: "user-1@example.test"},
		&models.Organization{ID: "organization-1", Name: "Organization", CreatedByID: "user-1"},
		&models.Workspace{ID: input.WorkspaceID, OrganizationID: "organization-1", Name: "Workspace"},
		&models.SocialAccount{ID: input.SocialAccountID, WorkspaceID: input.WorkspaceID, Slug: input.Provider, Platform: input.Provider, AccountID: input.SocialAccountID, AccessTokenEnc: []byte("token"), IsActive: true},
		&models.Publication{ID: input.PublicationID, WorkspaceID: input.WorkspaceID, CreatedByID: "user-1", Title: "Launch", Status: models.PublicationStatusScheduled},
		&models.Rendition{ID: input.RenditionID, PublicationID: input.PublicationID, SocialAccountID: input.SocialAccountID, TargetKey: input.TargetKey, Platform: input.Provider, Profile: models.ContentProfileShortText, Status: models.RenditionStatusScheduled},
		&models.PublicationAuthorization{
			ID: input.AuthorizationID, BatchID: "batch-" + input.Provider, WorkspaceID: input.WorkspaceID, PublicationID: input.PublicationID,
			RenditionID: input.RenditionID, Action: "publish", ActorOrigin: "worker", ActorUserID: "user-1", PublicationRevision: 1,
			SocialAccountID: input.SocialAccountID, TargetKey: input.TargetKey, ScheduledAt: now,
			ContentHash: "sha256:content", MediaHash: "sha256:media", SettingsHash: "sha256:settings",
			PolicyMode: "scheduled", ConfirmedAt: now,
		},
	} {
		_, err := db.NewInsert().Model(row).On("CONFLICT DO NOTHING").Exec(t.Context())
		require.NoError(t, err)
	}
	if input.Provider != "telegram" {
		return
	}
	_, err := db.NewInsert().Model(&models.TelegramConnection{
		SocialAccountID: input.SocialAccountID, WorkspaceID: input.WorkspaceID, ChatID: telegramChat, ChatType: "channel",
		InstalledAt: now, CoverageStartedAt: now, CoverageKind: telegram.CoverageSinceInstallation, PermissionsVerifiedAt: now, CreatedAt: now,
	}).On("CONFLICT DO NOTHING").Exec(t.Context())
	require.NoError(t, err)
}

// at matches one request by method, host and path. A leading API version in the
// path is ignored, because it changes without changing the protocol.
func at(method, address string) func(fakeCall) bool {
	return func(call fakeCall) bool {
		return call.method == method && call.host+apiVersion.ReplaceAllString(call.path, "/") == address
	}
}

var apiVersion = regexp.MustCompile(`^/v\d+(\.\d+)?/`)

func form(call fakeCall, name string) string {
	values, err := url.ParseQuery(call.body)
	if err != nil {
		return ""
	}
	return values.Get(name)
}

// routes answers requests from a table of "METHOD host/path" keys.
func routes(table map[string]reply) func(fakeCall, bool) (reply, bool) {
	return func(call fakeCall, _ bool) (reply, bool) {
		answer, known := table[call.method+" "+call.host+apiVersion.ReplaceAllString(call.path, "/")]
		return answer, known
	}
}

func noOtherRequests(fakeCall, bool) (reply, bool) { return reply{}, false }

func file(mime, name string, data []byte) func() []platform.UploadMediaRequest {
	return func() []platform.UploadMediaRequest {
		return []platform.UploadMediaRequest{{MimeType: mime, Filename: name, Size: int64(len(data)), Reader: bytes.NewReader(data)}}
	}
}

func graphTime() string { return time.Now().UTC().Format("2006-01-02T15:04:05-0700") }
