package publicationbuilder

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/memes"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/screenshottemplates"
	"github.com/openpost/backend/internal/services/contentreview"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// optionModel plays the model for one build of four posts. It plans once and
// then writes each post in its own request.
type optionModel struct {
	mu     sync.Mutex
	images []optionImage
	write  func(attempt int, request ai.GenerateRequest) optionDraft
	plans  int
	tries  map[string]int
}

func (model *optionModel) Generate(_ context.Context, request ai.GenerateRequest) (ai.GenerateResult, error) {
	model.mu.Lock()
	defer model.mu.Unlock()
	var value any
	switch request.ResponseSchema.Name {
	case "openpost_four_post_plans":
		model.plans++
		options := make([]optionPlan, 4)
		for index, label := range []string{"The result", "The preference", "The confession", "The observation"} {
			options[index] = optionPlan{Label: label, Point: "Point of " + label, Opening: "The fact", Shape: "one line", Image: optionImage{Kind: "none"}}
			if index < len(model.images) {
				options[index].Image = model.images[index]
			}
		}
		value = optionPlans{Options: options}
	case "openpost_post_option":
		label := regexp.MustCompile(`"plan":\{"label":"([^"]+)"`).FindStringSubmatch(request.UserPrompt)[1]
		if model.tries == nil {
			model.tries = map[string]int{}
		}
		model.tries[label]++
		request.UserPrompt = label + "\n" + request.UserPrompt
		value = model.write(model.tries[label], request)
	default:
		return ai.GenerateResult{}, fmt.Errorf("unexpected schema %s", request.ResponseSchema.Name)
	}
	data, err := json.Marshal(value)
	return ai.GenerateResult{Text: string(data), Model: "writer", RequestID: "write", Usage: ai.Usage{InputTokens: 10, OutputTokens: 20, TotalTokens: 30}}, err
}

func clearReview(ids *atomic.Int64, defect func(state string) string) contentreview.Checker {
	return contentreview.Checker{Model: "review", Evaluator: evaluationFunc(func(_ context.Context, request ai.EvaluationRequest) (ai.EvaluationResult, error) {
		answers := map[string]ai.Answer{}
		found := defect(string(request.State))
		for key := range request.Questions {
			probability := 0.01
			if key == found {
				probability = 0.95
			}
			answers[key] = ai.Answer{Kind: ai.QuestionNoul, Probability: &probability}
		}
		return ai.EvaluationResult{Answers: answers, RequestID: fmt.Sprintf("decision-%d", ids.Add(1)), Usage: ai.DecisionUsage{TotalTokens: new(int64(4))}}, nil
	})}
}

var xPost = OutputProfile{Key: "x.post", TextLimit: 280, MaxSegments: 1, MediaMaxCount: 4, AllowedMIMEs: []string{"image/*"}}

func TestFourPostBuildRewritesOnlyTheBrokenPost(t *testing.T) {
	t.Parallel()
	provider, err := memes.NewBuiltinProvider()
	require.NoError(t, err)
	model := &optionModel{images: []optionImage{{Kind: "none"}, {Kind: "meme", TemplateID: "drake", Brief: "Rejects more code, prefers fewer lines."}}}
	model.write = func(attempt int, request ai.GenerateRequest) optionDraft {
		label, prompt, _ := strings.Cut(request.UserPrompt, "\n")
		if label != "The preference" {
			assert.Empty(t, request.Images)
			return optionDraft{Text: label + ": 15,000 fewer lines, more product."}
		}
		assert.NotEmpty(t, request.Images, "the writer must see the picture it captions")
		if attempt == 1 {
			return optionDraft{Captions: []string{"more code"}, AltText: "Drake."}
		}
		assert.Contains(t, prompt, "exactly 2 entries")
		return optionDraft{Captions: []string{"more code", "more features"}, AltText: "Drake prefers more features."}
	}
	var decisions atomic.Int64
	service, err := New(model, Config{Model: "writer", Memes: provider, Decisions: clearReview(&decisions, func(string) string { return "" })})
	require.NoError(t, err)
	ctx, trace := withGenerationTrace(t.Context())
	result, err := service.Build(ctx, BuildInput{OptionCount: 4, Idea: "I deleted 15,000 lines and the product has more features now.", DestinationPolicy: DestinationPolicyRequireAll, Destinations: []Destination{{AccountID: "x-1", Platform: "x", AllowedOutputProfiles: []OutputProfile{xPost}}}})
	require.NoError(t, err)
	require.Len(t, result.Options, 4)
	require.Equal(t, "The preference", result.Options[1].Label)
	require.Empty(t, result.Options[1].CanonicalText, "a picture can carry the whole post")
	require.Equal(t, []string{"more code", "more features"}, result.Options[1].Destinations[0].Media.Document.Meme.Captions)
	require.Equal(t, map[string]int{"The result": 1, "The preference": 2, "The confession": 1, "The observation": 1}, model.tries)
	require.Equal(t, 1, model.plans)
	require.EqualValues(t, 4, decisions.Load(), "do not pay to review output that was already refused")
	_, _, usage := trace.encoded()
	require.Contains(t, usage, "decision-4")
	require.Contains(t, usage, `"total_tokens":196`)
}

func TestSourceBackedOptionEditsSurviveReloadAndCommit(t *testing.T) {
	t.Parallel()
	db := newBuilderApplicationTestDB(t)
	_, err := db.NewInsert().Model(&models.MediaAttachment{ID: "proof", WorkspaceID: "workspace-1", MimeType: "image/png", ProcessingStatus: "ready"}).Exec(t.Context())
	require.NoError(t, err)
	input := testBuildRequest(time.Now(), "source-option-test")
	input.Input.OptionCount = 4
	input.Input.Destinations[0].AllowedOutputProfiles[0].MediaMaxCount = 4
	input.Input.Destinations[0].AllowedOutputProfiles[0].AllowedMIMEs = []string{"image/*"}
	input.Assets = []BuildAsset{{MediaID: "proof", Role: "evidence", MayPublish: true}}
	app, err := NewApplication(db, packageBuilderFunc(func(_ context.Context, resolved BuildInput) (BuildResult, error) {
		require.Equal(t, "image/png", resolved.Sources[0].MIMEType)
		option := PostOption{ID: "option-1", Destinations: []DestinationPlan{{AccountID: "account-1", Platform: "x", Objective: "shares", Archetype: "artifact_joke", OutputProfile: "x.short_text", Preview: "The screenshot speaks for itself.", Segments: []SegmentPlan{{Body: "what the heck"}}, Media: MediaPlan{Treatment: "use_source", Role: "punchline", Brief: "Use the supplied screenshot.", SourceRef: "media:proof"}, Claims: []Claim{{Text: "The supplied screenshot", Status: "supported", SourceRefs: []string{"media:proof"}}}}}}
		return BuildResult{Options: []PostOption{option}}, nil
	}), ApplicationConfig{AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil }, AssetLoader: assetLoaderFunc(func(context.Context, string, []BuildAsset) (LoadedAssets, error) {
		return LoadedAssets{Sources: []SourceMaterial{{ID: "media:proof", Kind: "image", MIMEType: "image/png", Label: "proof.png", Publishable: true}}}, nil
	})})
	require.NoError(t, err)
	build, _, err := app.Enqueue(t.Context(), input)
	require.NoError(t, err)
	require.NoError(t, app.HandleJob(t.Context(), jobregistry.TypePublicationBuild, `{"build_id":"`+build.ID+`"}`))
	build, err = app.Get(t.Context(), "user-1", build.ID)
	require.NoError(t, err)
	edits := []OptionEdit{{AccountID: "account-1", Segments: []SegmentPlan{{Body: "someone really shipped this"}}}}
	saved, err := app.SaveOption(t.Context(), "user-1", build.ID, "option-1", build.Revision, edits)
	require.NoError(t, err)
	reloaded, err := app.Get(t.Context(), "user-1", build.ID)
	require.NoError(t, err)
	require.Equal(t, "someone really shipped this", reloaded.Result.Options[0].Destinations[0].Segments[0].Body)
	replayed, err := app.SaveOption(t.Context(), "user-1", build.ID, "option-1", build.Revision, edits)
	require.NoError(t, err, "a lost response must be safely recoverable")
	require.Equal(t, saved.Revision, replayed.Revision)
	_, err = app.SaveOption(t.Context(), "user-1", build.ID, "option-1", build.Revision, []OptionEdit{{AccountID: "account-1", Segments: []SegmentPlan{{Body: "obsolete client text"}}}})
	require.ErrorIs(t, err, ErrBuildNotReady, "stale different edits must not overwrite newer edits")
	publications := &publicationApplicationStub{}
	_, err = app.CommitOption(t.Context(), "user-1", build.ID, "option-1", build.Revision, nil, []OptionEdit{{AccountID: "account-1", Segments: []SegmentPlan{{Body: "obsolete client text"}}}}, publications)
	require.ErrorIs(t, err, ErrBuildNotReady, "stale selection must not overwrite saved edits")
	require.Zero(t, publications.createCalls)
	chosen, err := app.CommitOption(t.Context(), "user-1", build.ID, "option-1", saved.Revision, nil, edits, publications)
	require.NoError(t, err)
	require.Greater(t, chosen.Revision, saved.Revision)
	require.Equal(t, "proof", publications.command.Segments[0].Media[0].MediaID)
	require.Equal(t, "someone really shipped this", publications.command.Segments[0].Body)
	_, err = app.CommitOption(t.Context(), "user-1", build.ID, "option-1", build.Revision, nil, nil, publications)
	require.NoError(t, err, "a retry of the selected option remains idempotent")
	require.Equal(t, 1, publications.createCalls)
}

func TestFourPostBuildChecksEachPostAgainstTheSource(t *testing.T) {
	t.Parallel()
	for _, scenario := range []struct {
		name, second, failure string
	}{
		{name: "repaired", second: "My most productive day was mostly deleting things."},
		{name: "invented twice", second: "We still saved 200 hours.", failure: "invented_evidence"},
		{name: "too long", second: strings.Repeat("x", 281), failure: "exceeds x text limit of 280"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			t.Parallel()
			model := &optionModel{}
			model.write = func(attempt int, request ai.GenerateRequest) optionDraft {
				label, prompt, _ := strings.Cut(request.UserPrompt, "\n")
				if label != "The confession" {
					return optionDraft{Text: label + "."}
				}
				if attempt == 1 {
					return optionDraft{Text: "We saved 200 hours."}
				}
				assert.Contains(t, prompt, "a review found invented_evidence.")
				return optionDraft{Text: scenario.second}
			}
			var decisions atomic.Int64
			service, err := New(model, Config{Model: "writer", Decisions: clearReview(&decisions, func(state string) string {
				assert.Contains(t, state, "the cleanup")
				assert.NotContains(t, state, "Point of", "a plan is not evidence")
				if strings.Contains(state, "200 hours") {
					return "invented_evidence"
				}
				return ""
			})})
			require.NoError(t, err)
			result, err := service.Build(t.Context(), BuildInput{OptionCount: 4, Direction: DirectionInput{Angle: " the cleanup "}, Idea: "I deleted 15,000 lines. More features now.", DestinationPolicy: DestinationPolicyRequireAll, Destinations: []Destination{{AccountID: "x-1", Platform: "x", AllowedOutputProfiles: []OutputProfile{xPost}}}})
			if scenario.failure != "" {
				require.ErrorContains(t, err, scenario.failure)
				return
			}
			require.NoError(t, err)
			require.Equal(t, scenario.second, result.Options[2].CanonicalText)
			require.Equal(t, "the cleanup", result.Options[2].Direction.Angle)
			require.Equal(t, 2, model.tries["The confession"])
		})
	}
}

func TestFourPostBuildFitsEveryAccount(t *testing.T) {
	t.Parallel()
	thread := OutputProfile{Key: "x.thread", TextLimit: 280, MaxSegments: 10, MediaMaxCount: 4, AllowedMIMEs: []string{"image/*", "video/mp4"}}
	video := OutputProfile{Key: "youtube.video", TextLimit: 5_000, MaxSegments: 1, MediaMinCount: 1, MediaMaxCount: 1, AllowedMIMEs: []string{"video/mp4"}}
	destinations := []Destination{
		{AccountID: "x-1", Platform: "x", AllowedOutputProfiles: []OutputProfile{thread, xPost}},
		{AccountID: "bluesky-1", Platform: "bluesky", AllowedOutputProfiles: []OutputProfile{{Key: "bluesky.post", TextLimit: 300, MaxSegments: 1}}},
		{AccountID: "youtube-1", Platform: "youtube", AllowedOutputProfiles: []OutputProfile{video}},
	}
	model := &optionModel{write: func(_ int, request ai.GenerateRequest) optionDraft {
		label, prompt, _ := strings.Cut(request.UserPrompt, "\n")
		assert.Contains(t, prompt, `"shortest_text_limit":280`)
		draft := optionDraft{Text: label + ".", Title: "A title", UploadBrief: "Open on the timeline."}
		if label == "The result" {
			draft.Versions = []optionVersion{{Account: "a1", Parts: []string{"One.", "Two."}}}
		}
		return draft
	}}
	service, err := New(model, Config{Model: "writer"})
	require.NoError(t, err)
	build := func(policy DestinationPolicy) []PostOption {
		result, err := service.Build(t.Context(), BuildInput{OptionCount: 4, Idea: "The timeline snaps to the beat.", DestinationPolicy: policy, Destinations: destinations})
		require.NoError(t, err)
		require.Len(t, result.Options, 4)
		return result.Options
	}

	all := build(DestinationPolicyRequireAll)
	require.Equal(t, "x.thread", all[0].Destinations[0].OutputProfile)
	require.Equal(t, []SegmentPlan{{Body: "One."}, {Body: "Two."}}, all[0].Destinations[0].Segments)
	require.Equal(t, "The result.", all[0].CanonicalText, "the words most accounts share are the post")
	require.Equal(t, "x.post", all[1].Destinations[0].OutputProfile, "one post is not a thread")
	youtube := all[1].Destinations[2]
	require.Equal(t, "attach_video", youtube.Media.Treatment)
	require.Equal(t, "Open on the timeline.", youtube.Media.Brief)
	require.Equal(t, "A title", youtube.Segments[0].Title)
	require.Empty(t, all[1].Destinations[0].Segments[0].Title)

	recommended := build(DestinationPolicyRecommend)
	require.Len(t, recommended[1].Destinations, 2)
	require.Equal(t, "youtube-1", recommended[1].Skipped[0].AccountID)
}

func TestRenderedPrivateContextAssetCanBeExplicitlyAttached(t *testing.T) {
	t.Parallel()
	db := newBuilderApplicationTestDB(t)
	_, err := db.NewInsert().Model(&models.MediaAttachment{ID: "visual", WorkspaceID: "workspace-1", MimeType: "image/png", ProcessingStatus: "ready"}).Exec(t.Context())
	require.NoError(t, err)
	request := testBuildRequest(time.Now(), "rendered-private-context")
	request.Input.OptionCount = 4
	request.Input.Destinations[0].AllowedOutputProfiles[0].MediaMaxCount = 4
	request.Input.Destinations[0].AllowedOutputProfiles[0].AllowedMIMEs = []string{"image/*"}
	request.Assets = []BuildAsset{{MediaID: "visual", Role: "evidence", MayPublish: false}}
	document := &screenshottemplates.ScreenshotTemplateDocument{SchemaVersion: 1, TemplateID: "meme", Title: "Less code", Appearance: "light", Frame: "natural", TextSize: "normal", Meme: &screenshottemplates.ScreenshotTemplateMeme{TemplateID: "drake", Name: "Drake", Captions: []string{"More code", "Fewer lines"}, Format: "png", OverlayMediaIDs: []string{}}}
	app, err := NewApplication(db, packageBuilderFunc(func(context.Context, BuildInput) (BuildResult, error) {
		return BuildResult{Options: []PostOption{{ID: "option-1", Destinations: []DestinationPlan{{AccountID: "account-1", Platform: "x", Objective: "shares", Archetype: "artifact_joke", OutputProfile: "x.short_text", Preview: "Less code.", Segments: []SegmentPlan{{Body: "Less code."}}, Media: MediaPlan{Treatment: "meme", Role: "punchline", Brief: "A preference.", TemplateID: "drake", Document: document}}}}}}, nil
	}), ApplicationConfig{AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil }, AssetLoader: assetLoaderFunc(func(context.Context, string, []BuildAsset) (LoadedAssets, error) {
		return LoadedAssets{Sources: []SourceMaterial{{ID: "media:visual", Kind: "image", MIMEType: "image/png", Publishable: false}}}, nil
	})})
	require.NoError(t, err)
	build, _, err := app.Enqueue(t.Context(), request)
	require.NoError(t, err)
	require.NoError(t, app.HandleJob(t.Context(), jobregistry.TypePublicationBuild, `{"build_id":"`+build.ID+`"}`))
	build, err = app.Get(t.Context(), "user-1", build.ID)
	require.NoError(t, err)
	publications := &publicationApplicationStub{}
	_, err = app.CommitOption(t.Context(), "user-1", build.ID, "option-1", build.Revision, []OptionMedia{{AccountID: "account-1", MediaID: "visual"}}, nil, publications)
	require.NoError(t, err)
	require.Len(t, publications.command.Segments[0].Media, 1, "explicit rendered-image selection grants attachment permission")
	require.Equal(t, "visual", publications.command.Segments[0].Media[0].MediaID)
}
