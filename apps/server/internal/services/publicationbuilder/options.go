package publicationbuilder

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"unicode"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/memes"
	"github.com/openpost/backend/internal/screenshottemplates"
	"github.com/openpost/backend/internal/textutil"
	"golang.org/x/sync/errgroup"
)

const optionCount = 4

const optionPlanningPrompt = `ROLE: planner
From one idea, plan four posts a busy founder would be glad to choose between.
They must be four different posts, not four wordings of one. If two plans could end in the same sentence, replace one. Each takes its own way in. Pick the four that suit this idea:
- one short line that lands the point
- a small story with a before and an after, when the author gave both
- the lesson, rule or decision someone else can use tomorrow
- an honest opinion the idea leads to, said plainly
- a plain announcement with the useful detail
- a question the author would really want answered
- the detail people will not expect
- a joke at the author's own expense
Exactly one is very short. When the idea has several parts, one plan covers them all and the others each pick one. When the author asked for one kind of post, all four are that kind and differ in everything else.
Facts come only from what the author gave. Opinions, lessons and questions may go further, as long as the author would plainly agree with them.
label: two to four words that tell the four apart in a list. point: one sentence on what this post says that the others do not. opening: how it starts. shape: length and build, for example "one line", "three short paragraphs", "two sentences and a question". Plan a thread only when the author asked for one and an account has max_thread_parts.
Leave image.kind none unless a picture is the better post. use_source shows a supplied source marked publishable. Unless the author asked for pictures, at most two of the four may be a picture joke: meme, when one template in the catalogue makes exactly this joke, or template, a made-up screenshot (messages, group-chat, receipt or status-page) that makes it. Pick a meme by what it means, not by matching words, and never force one. attach_image and attach_video ask the author for a file: use them only when the author wants one. Honor locked_direction.media_preference. brief says what the picture shows or what the joke is; for a video it gives the first shot, what happens and how it pays off.`

const optionWritingPrompt = `ROLE: writer
Write one social post, exactly as its author would write it themselves.
Follow plan: its point, opening and shape. This post says plan.point and nothing that points_of_the_other_posts already say, so leave out every fact this point does not need. Facts come only from source_ledger. An opinion, lesson or question in the plan is the author's own.
The examples in a voice are posts this person wrote. Copy how they sound: length, rhythm, casing, punctuation, emoji and line breaks. Never copy what they say.
Do not explain why the point matters. Let it land and stop.
text goes to every account in candidate_destinations and fits shortest_text_limit. Add an entry to versions only for an account that needs different words, because of its own voice, language or limit, or because the plan is longer than the shortest limit and this account has the room. Usually versions is empty. parts holds one post; more than one only for a planned thread, up to that account's max_thread_parts.
Do not hint at something the post never says. When the plan has a picture, the picture does the talking and text is a short line or empty. When an account cannot take pictures, text has to work alone.`

const optionReplacementPrompt = `
Your first post told the same thing as another one in posts_already_written. Ignore plan and write a post the author would not find among them. They already tell the facts, so name only what a reader needs to follow and spend the post on what they leave out: what the author makes of it, what it asks of them now, a rule someone else could use, or a question to the reader. Open with other words and use another build. label: two to four words that name this post. point: one sentence on what it says that the others do not.`

// optionPlan is one of four directions before anyone writes it.
type optionPlan struct {
	Label   string      `json:"label"`
	Point   string      `json:"point"`
	Opening string      `json:"opening"`
	Shape   string      `json:"shape"`
	Image   optionImage `json:"image"`
}

type optionImage struct {
	Kind       string `json:"kind"`
	TemplateID string `json:"template_id"`
	SourceRef  string `json:"source_ref"`
	Brief      string `json:"brief"`
}

type optionPlans struct {
	Options []optionPlan `json:"options"`
}

// optionDraft is what one writer returns. Everything the author did not need a
// model for, such as formats and account bookkeeping, is filled in afterwards.
type optionDraft struct {
	Label       string          `json:"label"`
	Point       string          `json:"point"`
	Text        string          `json:"text"`
	Title       string          `json:"title"`
	Versions    []optionVersion `json:"versions"`
	Captions    []string        `json:"captions"`
	Scene       *optionScene    `json:"scene"`
	AltText     string          `json:"alt_text"`
	UploadBrief string          `json:"upload_brief"`
}

type optionVersion struct {
	Account string   `json:"account"`
	Title   string   `json:"title"`
	Parts   []string `json:"parts"`
}

type optionScene struct {
	Conversation *screenshottemplates.ScreenshotTemplateConversation `json:"conversation"`
	Receipt      *screenshottemplates.ScreenshotTemplateReceipt      `json:"receipt"`
	StatusPage   *screenshottemplates.ScreenshotTemplateStatus       `json:"status_page"`
}

// optionAccount is what a model needs to know about one account.
type optionAccount struct {
	Account    string `json:"account"`
	Platform   string `json:"platform"`
	Name       string `json:"name"`
	Voice      string `json:"voice"`
	TextLimit  int    `json:"text_limit,omitempty"`
	MaxParts   int    `json:"max_thread_parts,omitempty"`
	Pictures   bool   `json:"takes_pictures"`
	Videos     bool   `json:"takes_videos"`
	Needs      string `json:"needs_upload,omitempty"`
	NeedsTitle bool   `json:"needs_title,omitempty"`
}

type optionContext struct {
	Sources      []SourceMaterial           `json:"source_ledger"`
	Direction    DirectionInput             `json:"locked_direction"`
	Voices       map[string]VoiceDefinition `json:"voices"`
	Accounts     []optionAccount            `json:"candidate_destinations"`
	ShortestText int                        `json:"shortest_text_limit,omitempty"`
}

type optionBuild struct {
	service *Service
	input   BuildInput
	context optionContext
	sources sourceReferenceCatalog
	catalog memes.Catalog
}

// buildOptions plans four different posts in one short request, then writes
// them side by side, so four posts take as long as one.
func (service *Service) buildOptions(ctx context.Context, input BuildInput, report func(string) error) (BuildResult, error) {
	ctx, cancel := context.WithTimeout(ctx, service.timeout)
	defer cancel()
	supported, skipped := partitionDestinations(input.Destinations)
	if len(supported) == 0 {
		return BuildResult{}, errors.New("none of the selected destinations can be adapted")
	}
	input.Destinations = supported
	build := &optionBuild{service: service, input: input, context: optionContextFor(input), sources: sourceReferenceCatalogFor(input)}
	if slices.ContainsFunc(build.context.Accounts, func(account optionAccount) bool { return account.Pictures }) {
		catalog, err := service.optionTemplateCatalog(ctx)
		if err != nil {
			return BuildResult{}, err
		}
		build.catalog = catalog
	}
	if err := reportBuildProgress(report, BuildPhaseDirecting); err != nil {
		return BuildResult{}, err
	}
	plans, err := build.plan(ctx)
	if err != nil {
		return BuildResult{}, err
	}
	if err := reportBuildProgress(report, BuildPhaseDrafting); err != nil {
		return BuildResult{}, err
	}
	options := make([]PostOption, len(plans))
	writers, writing := errgroup.WithContext(ctx)
	for index := range plans {
		writers.Go(func() error {
			option, err := build.write(writing, index, plans)
			if err != nil {
				return err
			}
			options[index] = option
			return nil
		})
	}
	if err := writers.Wait(); err != nil {
		return BuildResult{}, err
	}
	if err := build.replaceRetold(ctx, options, plans); err != nil {
		return BuildResult{}, err
	}
	for i := range options {
		options[i].Skipped = append(options[i].Skipped, skipped...)
	}
	return BuildResult{Options: options, Sources: resolvedSourceIndex(input)}, nil
}

// replaceRetold writes a post again when it came out as another post in other
// words, which happens when an idea holds a single fact. Two similar posts beat
// no posts, so a second try that fails leaves the first one in place.
func (build *optionBuild) replaceRetold(ctx context.Context, options []PostOption, plans []optionPlan) error {
	written := make([]string, len(options))
	for index, option := range options {
		written[index] = option.CanonicalText
	}
	var writers errgroup.Group
	for index := range options {
		if len(options[index].Skipped) > 0 || plans[index].Image.Kind != "none" || !slices.ContainsFunc(written[:index], func(text string) bool { return retells(written[index], text) }) {
			continue
		}
		writers.Go(func() error {
			option, err := build.write(ctx, index, plans, written...)
			if err != nil {
				slog.WarnContext(ctx, "A post that repeats another could not be replaced", "error", err)
				return ctx.Err()
			}
			if len(option.Skipped) > 0 {
				return nil
			}
			options[index] = option
			return nil
		})
	}
	return writers.Wait()
}

// retells says whether two posts share most of their words.
func retells(left, right string) bool {
	first, second := wordSet(left), wordSet(right)
	shared := 0
	for word := range first {
		if _, both := second[word]; both {
			shared++
		}
	}
	return shared*2 >= len(first)+len(second)-shared && shared > 0
}

func wordSet(text string) map[string]struct{} {
	words := map[string]struct{}{}
	for _, word := range strings.FieldsFunc(strings.ToLower(text), func(char rune) bool { return !unicode.IsLetter(char) && !unicode.IsNumber(char) }) {
		words[word] = struct{}{}
	}
	return words
}

func optionContextFor(input BuildInput) optionContext {
	result := optionContext{Sources: generationSources(input), Direction: input.Direction, Voices: map[string]VoiceDefinition{}}
	voiceNames := map[string]string{}
	for index, destination := range input.Destinations {
		voice, known := voiceNames[destination.Voice.ID]
		if !known || destination.Voice.ID == "" {
			voice = fmt.Sprintf("v%d", len(result.Voices)+1)
			voiceNames[destination.Voice.ID] = voice
			result.Voices[voice] = destination.Voice.Definition
		}
		account := optionAccountFor(destination)
		account.Account, account.Voice = fmt.Sprintf("a%d", index+1), voice
		result.Accounts = append(result.Accounts, account)
		if account.TextLimit > 0 && (result.ShortestText == 0 || account.TextLimit < result.ShortestText) {
			result.ShortestText = account.TextLimit
		}
	}
	// One video can serve every account that needs a file, so do not ask for a
	// picture as well.
	if slices.ContainsFunc(result.Accounts, func(account optionAccount) bool { return account.Needs == "video" }) {
		for index := range result.Accounts {
			if account := &result.Accounts[index]; account.Needs == "image" && account.Videos {
				account.Needs = "video"
			}
		}
	}
	return result
}

func optionAccountFor(destination Destination) optionAccount {
	account := optionAccount{Platform: destination.Platform, Name: destination.Label}
	textOnly := false
	for _, profile := range destination.AllowedOutputProfiles {
		if profile.MediaMinCount > 1 {
			continue
		}
		if account.TextLimit == 0 || (profile.MediaMinCount == 0 && !textOnly) {
			account.TextLimit = profile.TextLimit
		}
		textOnly = textOnly || profile.MediaMinCount == 0
		if profile.MaxSegments > 1 {
			account.MaxParts = max(account.MaxParts, profile.MaxSegments)
		}
		account.Pictures = account.Pictures || profileTakes(profile, MediaPlan{Treatment: "attach_image"}, nil)
		account.Videos = account.Videos || profileTakes(profile, MediaPlan{Treatment: "attach_video"}, nil)
		if capability, found := capabilities.FindOutput(destination.Platform, profile.Key); found {
			account.NeedsTitle = account.NeedsTitle || capability.TitleRequired
		}
	}
	switch {
	case textOnly:
	case account.Pictures:
		account.Needs = "image"
	case account.Videos:
		account.Needs = "video"
	}
	return account
}

// profileTakes says whether an output profile can carry this one attachment.
func profileTakes(profile OutputProfile, media MediaPlan, sources sourceReferenceCatalog) bool {
	source := sourceReference{mimeType: "image/png"}
	switch media.Treatment {
	case "none":
		return profile.MediaMinCount == 0
	case "attach_video":
		source.mimeType = "video/mp4"
	case "use_source":
		source = sources[media.SourceRef]
	}
	return profile.MediaMinCount <= 1 && profile.MediaMaxCount > 0 && sourceMIMEAllowed(source, profile.AllowedMIMEs)
}

func (build *optionBuild) plan(ctx context.Context) ([]optionPlan, error) {
	prompt, err := encodeGenerationInput("idea_input", build.context)
	if err != nil {
		return nil, err
	}
	system := optionPlanningPrompt
	if len(build.catalog.Templates) > 0 {
		catalogue, err := json.Marshal(memes.RoutingIndex(build.catalog))
		if err != nil {
			return nil, err
		}
		// The catalogue never changes between builds, so it leads the request
		// where providers can reuse it.
		system += "\nMEME CATALOGUE\n" + string(catalogue)
	}
	input := build.input
	plans, err := generateValidated(ctx, build.service, "options_director", "", ai.GenerateRequest{
		SystemPrompt: system, UserPrompt: prompt, ResponseSchema: optionPlansSchema(build),
		Parts: input.Parts, Images: input.Images, Files: input.Files, Audio: input.Audio, Videos: input.Videos,
		MaxOutputTokens: 4_000, ReasoningEffort: ai.ReasoningEffortLow,
	}, func(plans *optionPlans) error {
		if len(plans.Options) != optionCount {
			return errors.New("exactly four plans are required")
		}
		for index := range plans.Options {
			if err := build.checkPlan(&plans.Options[index]); err != nil {
				return fmt.Errorf("plan %d: %w", index+1, err)
			}
		}
		return nil
	})
	return plans.Options, err
}

func (build *optionBuild) checkPlan(plan *optionPlan) error {
	if strings.TrimSpace(plan.Label) == "" || strings.TrimSpace(plan.Point) == "" {
		return errors.New("a plan needs a label and a point")
	}
	if plan.Image.Kind == "" || plan.Image.Kind == "none" {
		plan.Image = optionImage{Kind: "none"}
		return nil
	}
	if plan.Image.Kind != "use_source" {
		plan.Image.SourceRef = ""
	}
	if !slices.Contains([]string{"meme", "template"}, plan.Image.Kind) {
		plan.Image.TemplateID = ""
	}
	if err := validatePlannedTemplate(plan.media(), build.catalog); err != nil {
		return err
	}
	return validateMediaPlan(plan.media(), build.sources)
}

func (plan optionPlan) media() MediaPlan {
	if plan.Image.Kind == "none" {
		return textOnlyMedia
	}
	role := "proof"
	if plan.Image.Kind == "meme" || plan.Image.Kind == "template" {
		role = "punchline"
	}
	return MediaPlan{Treatment: plan.Image.Kind, Role: role, Brief: plan.Image.Brief, SourceRef: plan.Image.SourceRef, TemplateID: plan.Image.TemplateID}
}

var textOnlyMedia = MediaPlan{Treatment: "none", Role: "none", Brief: "Text only."}

// write turns one plan into a post. When written holds the finished posts, this
// post repeated one of them and its plan gives way to something they do not say.
func (build *optionBuild) write(ctx context.Context, index int, plans []optionPlan, written ...string) (PostOption, error) {
	plan := plans[index]
	input := build.input
	templates, images, err := build.selectedMeme(ctx, plan)
	if err != nil {
		return PostOption{}, err
	}
	others := make([]string, 0, len(plans)-1)
	for other := range plans {
		if other != index {
			others = append(others, plans[other].Point)
		}
	}
	prompt, err := encodeGenerationInput("post_input", struct {
		optionContext
		Plan     optionPlan       `json:"plan"`
		Others   []string         `json:"points_of_the_other_posts"`
		Template []memes.Template `json:"meme_template,omitempty"`
		Written  []string         `json:"posts_already_written,omitempty"`
	}{build.context, plan, others, templates, written})
	if err != nil {
		return PostOption{}, err
	}
	system := optionWritingPrompt + optionVisualPrompt(plan, build.context.Accounts)
	if len(written) > 0 {
		system += optionReplacementPrompt
	}
	var option, partial PostOption
	_, err = generateValidated(ctx, build.service, "options_writer", "", ai.GenerateRequest{
		SystemPrompt: system, UserPrompt: prompt, ResponseSchema: optionDraftSchema(build, plan, templates, len(written) > 0),
		Parts: input.Parts, Images: append(slices.Clone(input.Images), images...), Files: input.Files, Audio: input.Audio, Videos: input.Videos,
		MaxOutputTokens: 12_000, ReasoningEffort: ai.ReasoningEffortLow,
	}, func(draft *optionDraft) error {
		if len(written) > 0 {
			plan.Label, plan.Point = draft.Label, draft.Point
		}
		assembled, err := build.assemble(index, plan, *draft, templates, partial.Destinations)
		if err != nil {
			if len(assembled.Destinations) > 0 {
				partial = assembled
			}
			return err
		}
		option = assembled
		return build.check(ctx, option, templates)
	})
	if err != nil && len(partial.Destinations) > 0 && knownGenerationProblem(generationProblem(err)) {
		// A broken repair must not discard the usable accounts. They still
		// need the same factual and author-choice review as a complete post.
		if reviewErr := build.check(ctx, partial, templates); reviewErr != nil {
			return PostOption{}, &generationFailure{code: failureReviewRejected, cause: reviewErr}
		}
		return partial, nil
	}
	return option, err
}

func optionVisualPrompt(plan optionPlan, accounts []optionAccount) string {
	prompt := ""
	if slices.ContainsFunc(accounts, func(account optionAccount) bool { return account.Needs != "" }) {
		prompt = "\nAccounts with needs_upload publish this post with a file the author still has to make. upload_brief tells the author what to make, in one or two sentences: for a picture what it shows, for a video the first shot, what happens and how it ends."
	}
	switch plan.Image.Kind {
	case "meme":
		return prompt + "\nFill every caption box of meme_template in order. caption_roles says what each box is for. Use a few plain words per box, and never explain the joke. alt_text describes the finished picture."
	case "template":
		return prompt + "\nFill scene for the made-up screenshot. Keep it short and clearly a joke: use invented subjects, never a real person's words or a real record. alt_text describes the picture and says it is made up."
	default:
		return prompt
	}
}

// assemble turns a draft into one complete rendition per account and applies
// each network's own limits.
func (build *optionBuild) assemble(index int, plan optionPlan, draft optionDraft, templates []memes.Template, kept []DestinationPlan) (PostOption, error) {
	media, err := build.draftMedia(plan, draft, templates, kept)
	if err != nil {
		return PostOption{}, err
	}
	versions, err := build.versionsByAccount(draft)
	if err != nil {
		return PostOption{}, err
	}
	option := PostOption{ID: fmt.Sprintf("option-%d", index+1), Label: strings.TrimSpace(plan.Label), Destinations: []DestinationPlan{}, Skipped: []SkippedDestination{}, ReviewFlags: []ReviewFlag{}}
	uploads := []DestinationPlan{}
	var problems []error
	for position, account := range build.context.Accounts {
		destination := build.input.Destinations[position]
		if i := slices.IndexFunc(kept, func(plan DestinationPlan) bool { return plan.AccountID == destination.AccountID }); i >= 0 {
			option.Destinations = append(option.Destinations, kept[i])
			continue
		}
		version, own := versions[account.Account]
		if !own || len(version.Parts) == 0 {
			version.Parts = []string{draft.Text}
		}
		if strings.TrimSpace(version.Title) == "" {
			version.Title = draft.Title
		}
		rendition, planned, err := build.rendition(destination, account, version, media, draft.UploadBrief)
		if err != nil {
			problems = append(problems, fmt.Errorf("account %s: %w", account.Account, err))
			option.Skipped = append(option.Skipped, failedDestination(destination))
			continue
		}
		if planned || build.input.DestinationPolicy == DestinationPolicyRequireAll {
			option.Destinations = append(option.Destinations, rendition)
			continue
		}
		uploads = append(uploads, rendition)
	}
	// A recommended account is left out when it would need a file the author did
	// not plan for, unless every account does.
	if len(option.Destinations) == 0 {
		option.Destinations, uploads = uploads, nil
	}
	for _, rendition := range uploads {
		option.Skipped = append(option.Skipped, SkippedDestination{AccountID: rendition.AccountID, Platform: rendition.Platform, Reason: "This account needs a picture or video of its own."})
	}
	if len(option.Destinations) == 0 {
		return PostOption{}, errors.Join(problems...)
	}
	option.CanonicalText = sharedText(option.Destinations)
	option.Direction = build.direction(plan, option, media)
	return option, errors.Join(problems...)
}

func (build *optionBuild) versionsByAccount(draft optionDraft) (map[string]optionVersion, error) {
	versions := map[string]optionVersion{}
	for _, version := range draft.Versions {
		if _, repeated := versions[version.Account]; repeated || !slices.ContainsFunc(build.context.Accounts, func(account optionAccount) bool { return account.Account == version.Account }) {
			return nil, fmt.Errorf("versions names an unknown or repeated account %q", version.Account)
		}
		versions[version.Account] = version
	}
	return versions, nil
}

// rendition fits one post into the first format that carries it. It reports
// whether that worked with the planned picture, rather than an extra upload.
func (build *optionBuild) rendition(destination Destination, account optionAccount, version optionVersion, planned MediaPlan, uploadBrief string) (DestinationPlan, bool, error) {
	fallback := textOnlyMedia
	if account.Needs != "" {
		fallback = MediaPlan{Treatment: "attach_" + account.Needs, Role: "proof", Brief: textutil.FirstNonEmpty(strings.TrimSpace(uploadBrief), planned.Brief)}
	}
	rendition := DestinationPlan{AccountID: destination.AccountID, Platform: destination.Platform, Claims: []Claim{}, Warnings: []string{}, FollowUpNotes: []string{}}
	for _, part := range version.Parts {
		rendition.Segments = append(rendition.Segments, SegmentPlan{Body: strings.TrimSpace(part)})
	}
	if account.NeedsTitle {
		rendition.Segments[0].Title = strings.TrimSpace(version.Title)
	}
	rendition.Preview = firstBuilderLine(rendition.Segments[0].Body)
	profiles := slices.Clone(destination.AllowedOutputProfiles)
	slices.SortStableFunc(profiles, func(left, right OutputProfile) int {
		return threadOrder(left, len(version.Parts)) - threadOrder(right, len(version.Parts))
	})
	for _, media := range []MediaPlan{planned, fallback} {
		var problem error
		for _, profile := range profiles {
			if !profileTakes(profile, media, build.sources) || len(version.Parts) > max(profile.MaxSegments, 1) {
				continue
			}
			rendition.OutputProfile, rendition.Media = profile.Key, media
			err := validateDestinationContent(rendition, destination, build.sources)
			if err == nil {
				return rendition, media.Treatment == planned.Treatment, nil
			}
			if problem == nil {
				problem = err
			}
		}
		if problem != nil {
			return DestinationPlan{}, false, problem
		}
	}
	return DestinationPlan{}, false, fmt.Errorf("takes at most %d parts", max(account.MaxParts, 1))
}

// threadOrder tries thread formats last for a single post.
func threadOrder(profile OutputProfile, parts int) int {
	if parts == 1 && profile.MaxSegments > 1 {
		return 1
	}
	return 0
}

func (build *optionBuild) draftMedia(plan optionPlan, draft optionDraft, templates []memes.Template, kept []DestinationPlan) (MediaPlan, error) {
	// All accounts that use a generated visual must share the same document.
	for _, version := range kept {
		if version.Media.Document != nil {
			return version.Media, nil
		}
	}
	media := plan.media()
	if media.Treatment != "meme" && media.Treatment != "template" {
		return media, nil
	}
	media.AltText = strings.TrimSpace(draft.AltText)
	document := &screenshottemplates.ScreenshotTemplateDocument{
		SchemaVersion: screenshottemplates.SchemaVersion, TemplateID: media.TemplateID, Title: strings.TrimSpace(plan.Label),
		Appearance: "light", Frame: "natural", TextSize: "normal",
	}
	if media.Treatment == "meme" {
		if len(draft.Captions) != templates[0].Lines {
			return MediaPlan{}, fmt.Errorf("captions needs exactly %d entries, one per box of the meme", templates[0].Lines)
		}
		document.TemplateID = "meme"
		document.Meme = &screenshottemplates.ScreenshotTemplateMeme{
			TemplateID: templates[0].ID, Name: templates[0].Name, Captions: draft.Captions,
			OverlayMediaIDs: []string{}, Format: "png", AltText: media.AltText,
		}
	} else if draft.Scene != nil {
		document.Conversation, document.Receipt, document.StatusPage = draft.Scene.Conversation, draft.Scene.Receipt, draft.Scene.StatusPage
	}
	if err := screenshottemplates.Validate(*document); err != nil {
		return MediaPlan{}, err
	}
	media.Document = document
	return media, validateGeneratedDocumentMedia(document)
}

// direction keeps the plan with the post. The author's own choices replace
// whatever the plan assumed.
func (build *optionBuild) direction(plan optionPlan, option PostOption, media MediaPlan) DirectorPlan {
	media.Document = nil
	route := "thesis_led"
	if media.Treatment != "none" {
		route = "artifact_led"
	}
	direction := DirectorPlan{
		CanonicalText: option.CanonicalText, FactualKernel: []string{}, Thesis: strings.TrimSpace(plan.Point), Angle: strings.TrimSpace(plan.Point),
		Route: route, Claims: []Claim{}, Media: media, Destinations: []DestinationDecision{},
	}
	restoreLockedDirection(&direction, build.input.Direction)
	for _, rendition := range option.Destinations {
		direction.Destinations = append(direction.Destinations, DestinationDecision{AccountID: rendition.AccountID, Include: true})
	}
	for _, skipped := range option.Skipped {
		direction.Destinations = append(direction.Destinations, DestinationDecision{AccountID: skipped.AccountID, Reason: skipped.Reason})
	}
	return direction
}

// check compares one finished post with what the author said.
func (build *optionBuild) check(ctx context.Context, option PostOption, templates []memes.Template) error {
	type post struct {
		Texts  []string                                        `json:"texts"`
		Visual *screenshottemplates.ScreenshotTemplateDocument `json:"visual,omitempty"`
	}
	written := post{}
	for _, rendition := range option.Destinations {
		if rendition.Media.Document != nil {
			written.Visual = rendition.Media.Document
		}
		for _, segment := range rendition.Segments {
			if text := strings.TrimSpace(segment.Title + "\n" + segment.Body); text != "" && !slices.Contains(written.Texts, text) {
				written.Texts = append(written.Texts, text)
			}
		}
	}
	state := map[string]any{"source_ledger": build.context.Sources, "locked_direction": build.input.Direction, "rendered_post": written, "selected_templates": templates}
	defects, err := build.service.checkPosts(ctx, "options_decision", state, written.Visual != nil)
	if err != nil {
		return err
	}
	if len(defects) > 0 {
		return fmt.Errorf("a review found %s. Say only what source_ledger supports and keep the author's choices", strings.Join(defects, ", "))
	}
	return nil
}

func (build *optionBuild) selectedMeme(ctx context.Context, plan optionPlan) ([]memes.Template, []ai.Image, error) {
	if plan.Image.Kind != "meme" {
		return nil, nil, nil
	}
	index := slices.IndexFunc(build.catalog.Templates, func(template memes.Template) bool { return template.ID == plan.Image.TemplateID })
	selected := []memes.Template{build.catalog.Templates[index]}
	provider, ok := build.service.memes.(memes.TemplateImageProvider)
	if !ok {
		return selected, nil, nil
	}
	blank, err := provider.TemplateImage(ctx, plan.Image.TemplateID)
	if err != nil {
		return nil, nil, fmt.Errorf("load selected meme visual: %w", err)
	}
	return selected, []ai.Image{{Data: blank.Data, MIMEType: blank.MIMEType}}, nil
}

// sharedSegments is the post most accounts publish. Those accounts keep
// following it; only the others get words of their own.
func sharedSegments(plans []DestinationPlan) []SegmentPlan {
	counts := map[string]int{}
	var shared []SegmentPlan
	most := 0
	for _, plan := range plans {
		bodies := make([]string, 0, len(plan.Segments))
		for _, segment := range plan.Segments {
			bodies = append(bodies, segment.Body)
		}
		key := strings.Join(bodies, "\x00")
		counts[key]++
		if len(plan.Segments) > 0 && counts[key] > most {
			shared, most = plan.Segments, counts[key]
		}
	}
	return shared
}

func sharedText(plans []DestinationPlan) string {
	if shared := sharedSegments(plans); len(shared) > 0 {
		return shared[0].Body
	}
	return ""
}

func restoreLockedDirection(plan *DirectorPlan, input DirectionInput) {
	if value := strings.TrimSpace(input.Outcome); value != "" {
		plan.Outcome = value
	}
	if value := strings.TrimSpace(input.Audience); value != "" {
		plan.Audience = value
	}
	if value := strings.TrimSpace(input.Angle); value != "" {
		plan.Angle = value
	}
}

func validatePlannedTemplate(plan MediaPlan, catalog memes.Catalog) error {
	switch plan.Treatment {
	case "meme":
		for _, template := range catalog.Templates {
			if template.ID == plan.TemplateID {
				return nil
			}
		}
		return errors.New("select a meme from the available catalogue")
	case "template":
		if !slices.Contains(screenshotFamilies, plan.TemplateID) {
			return errors.New("select a supported screenshot template")
		}
	case "none", "use_source", "attach_image", "attach_video":
		if plan.TemplateID != "" {
			return errors.New("this media treatment cannot choose a template")
		}
	default:
		return errors.New("choose a producible visual or explicit image/video upload")
	}
	return nil
}

func validateGeneratedDocumentMedia(document *screenshottemplates.ScreenshotTemplateDocument) error {
	if conversation := document.Conversation; conversation != nil {
		for _, person := range conversation.People {
			if person.AvatarMediaID != "" {
				return errors.New("generated people cannot invent avatar media")
			}
		}
		for _, message := range conversation.Messages {
			if message.ImageMediaID != "" {
				return errors.New("generated messages cannot invent image media")
			}
		}
	}
	return nil
}

func (service *Service) optionTemplateCatalog(ctx context.Context) (memes.Catalog, error) {
	catalog := memes.Catalog{}
	if service.memes != nil && service.memes.Available() {
		var err error
		catalog, err = service.memes.Templates(ctx)
		if err != nil {
			return memes.Catalog{}, fmt.Errorf("load creative template catalogue: %w", err)
		}
	}
	return catalog, nil
}
