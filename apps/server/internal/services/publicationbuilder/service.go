package publicationbuilder

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/memes"
	"github.com/openpost/backend/internal/services/contentreview"
)

const defaultTimeout = 90 * time.Second

const maxReviewOutputTokens = 8_000

type Config struct {
	Model     string
	Timeout   time.Duration
	Decisions contentreview.Checker
	Memes     memes.Provider
}

type Service struct {
	generator ai.Generator
	model     string
	timeout   time.Duration
	decisions contentreview.Checker
	memes     memes.Provider
}

func New(generator ai.Generator, config Config) (*Service, error) {
	if generator == nil {
		return nil, errors.New("publication builder AI generator is required")
	}
	model := strings.TrimSpace(config.Model)
	if model == "" {
		return nil, errors.New("publication builder AI model is required")
	}
	timeout := config.Timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	return &Service{generator: generator, model: model, timeout: timeout, decisions: config.Decisions, memes: config.Memes}, nil
}

func (service *Service) Build(ctx context.Context, input BuildInput) (BuildResult, error) {
	return service.BuildWithProgress(ctx, input, nil)
}

func (service *Service) BuildWithProgress(
	ctx context.Context,
	input BuildInput,
	report func(string) error,
) (BuildResult, error) {
	if err := validateBuildInput(input); err != nil {
		return BuildResult{}, err
	}
	if input.DestinationPolicy == "" {
		input.DestinationPolicy = DestinationPolicyRecommend
	}
	if input.SeriesCount > 0 {
		return service.planSeries(ctx, input)
	}
	if input.OptionCount == 4 {
		return service.buildOptions(ctx, input, report)
	}
	return service.buildSingle(ctx, input, report)
}

func (service *Service) buildSingle(ctx context.Context, input BuildInput, report func(string) error) (BuildResult, error) {
	supported, skipped := partitionDestinations(input.Destinations)
	if len(supported) == 0 {
		return BuildResult{}, errors.New("none of the selected destinations can be adapted")
	}
	requestCtx, cancel := context.WithTimeout(ctx, service.timeout)
	defer cancel()

	if err := reportBuildProgress(report, BuildPhaseDirecting); err != nil {
		return BuildResult{}, err
	}
	director, err := service.direct(requestCtx, input, supported)
	if err != nil {
		return BuildResult{}, err
	}
	if err := reportBuildProgress(report, BuildPhaseDrafting); err != nil {
		return BuildResult{}, err
	}
	destinationPlans, decisionSkips, err := service.draftDestinations(requestCtx, input, director, supported)
	if err != nil {
		return BuildResult{}, err
	}
	skipped = append(skipped, decisionSkips...)
	if len(decisionSkips) > 0 {
		supported = reviewDestinations(supported, &director, destinationPlans)
		input.Destinations = supported
	}
	if err := reportBuildProgress(report, BuildPhaseReviewing); err != nil {
		return BuildResult{}, err
	}
	state := map[string]any{"source_ledger": generationSources(input), "locked_direction": input.Direction, "candidate_destinations": supported, "director_plan": director, "destination_plans": destinationPlans}
	defects, err := service.checkPosts(requestCtx, "single_decision", state, hasTemplate(destinationPlans))
	if err != nil {
		return BuildResult{}, err
	}
	// Always retain the generative reviewer until recall has been measured.
	flags, replacements, approved, err := service.review(requestCtx, input, director, destinationPlans, defects)
	if err != nil {
		return BuildResult{}, err
	}
	recordFirstReview(requestCtx, approved)
	if !approved {
		if len(replacements) == 0 {
			return BuildResult{}, &generationFailure{code: failureReviewRejected, cause: errors.New("publication review rejected the generated package")}
		}
		if err := applyReviewReplacements(destinationPlans, replacements, supported, sourceReferenceCatalogFor(input)); err != nil {
			return BuildResult{}, err
		}
		secondFlags, _, secondApproved, err := service.review(requestCtx, input, director, destinationPlans, nil)
		if err != nil {
			return BuildResult{}, err
		}
		flags = append(flags, secondFlags...)
		if !secondApproved {
			return BuildResult{}, &generationFailure{code: failureReviewRejected, cause: errors.New("publication review rejected the repaired package")}
		}
	}

	return BuildResult{
		CanonicalText: director.CanonicalText,
		Direction:     director,
		Destinations:  destinationPlans,
		Skipped:       skipped,
		ReviewFlags:   flags,
	}, nil
}

// Keep failed versions out of review without changing the saved request.
func reviewDestinations(supported []Destination, director *DirectorPlan, plans []DestinationPlan) []Destination {
	included := make(map[string]bool, len(plans))
	for _, plan := range plans {
		included[plan.AccountID] = true
	}
	for i, decision := range director.Destinations {
		if decision.Include && !included[decision.AccountID] {
			director.Destinations[i].Include = false
			director.Destinations[i].Reason = skippedVersionReason
		}
	}
	return slices.DeleteFunc(supported, func(d Destination) bool { return !included[d.AccountID] })
}

func reportBuildProgress(report func(string) error, phase string) error {
	if report == nil {
		return nil
	}
	if err := report(phase); err != nil {
		return fmt.Errorf("record publication build phase %s: %w", phase, err)
	}
	return nil
}

func (service *Service) direct(ctx context.Context, input BuildInput, supported []Destination) (DirectorPlan, error) {
	prompt, err := directorPrompt(input, supported)
	if err != nil {
		return DirectorPlan{}, err
	}
	return generateValidated(ctx, service, "director", "", ai.GenerateRequest{
		SystemPrompt: directorSystemPrompt, UserPrompt: prompt,
		Parts: input.Parts, Images: input.Images, Files: input.Files, Audio: input.Audio, Videos: input.Videos,
		ResponseSchema: directorResponseSchema(supported, input), MaxOutputTokens: 4_000,
		ReasoningEffort: ai.ReasoningEffortMedium,
	}, func(plan *DirectorPlan) error {
		// Authored choices are input state, not model output.
		if outcome := strings.TrimSpace(input.Direction.Outcome); outcome != "" {
			plan.Outcome = outcome
		}
		if audience := strings.TrimSpace(input.Direction.Audience); audience != "" {
			plan.Audience = audience
		}
		if angle := strings.TrimSpace(input.Direction.Angle); angle != "" {
			plan.Angle = angle
		}
		return validateDirector(*plan, supported, sourceReferenceCatalogFor(input), input.DestinationPolicy)
	})
}

func (service *Service) draftDestinations(
	ctx context.Context,
	input BuildInput,
	director DirectorPlan,
	supported []Destination,
) ([]DestinationPlan, []SkippedDestination, error) {
	decisions := make(map[string]DestinationDecision, len(director.Destinations))
	for _, decision := range director.Destinations {
		decisions[decision.AccountID] = decision
	}
	included := make([]Destination, 0, len(supported))
	skipped := make([]SkippedDestination, 0)
	for _, destination := range supported {
		decision := decisions[destination.AccountID]
		if !decision.Include {
			skipped = append(skipped, SkippedDestination{AccountID: destination.AccountID, Platform: destination.Platform, Reason: decision.Reason})
			continue
		}
		included = append(included, destination)
	}

	plans := make([]DestinationPlan, len(included))
	failures := make([]error, len(included))
	var wait sync.WaitGroup
	for index, destination := range included {
		wait.Go(func() {
			policy, _ := policyFor(destination.Platform)
			plans[index], failures[index] = service.draftDestination(ctx, input, director, destination, policy)
		})
	}
	// Collect every call before taking the usage snapshot, even on failure.
	wait.Wait()
	kept := plans[:0]
	for index, err := range failures {
		if err == nil {
			kept = append(kept, plans[index])
			continue
		}
		if !knownGenerationProblem(generationProblem(err)) {
			return nil, nil, err
		}
		skipped = append(skipped, failedDestination(included[index]))
	}
	if len(kept) == 0 {
		return nil, nil, failures[0]
	}
	return kept, skipped, nil
}

const skippedVersionReason = "OpenPost could not prepare a usable version for this account."

func failedDestination(destination Destination) SkippedDestination {
	return SkippedDestination{AccountID: destination.AccountID, Platform: destination.Platform,
		Reason: skippedVersionReason}
}

func (service *Service) draftDestination(ctx context.Context, input BuildInput, director DirectorPlan, destination Destination, policy platformPolicy) (DestinationPlan, error) {
	prompt, err := adapterPrompt(input, director, destination)
	if err != nil {
		return DestinationPlan{}, err
	}
	sources := sourceReferenceCatalogFor(input)
	return generateValidated(ctx, service, "adapter", destination.AccountID, ai.GenerateRequest{
		SystemPrompt: adapterSystemPrompt, UserPrompt: prompt,
		ResponseSchema:  adapterResponseSchema(destination, policy, sources),
		MaxOutputTokens: 3_000, ReasoningEffort: ai.ReasoningEffortLow,
	}, func(plan *DestinationPlan) error {
		plan.Platform = destination.Platform
		if !policy.Native {
			plan.Warnings = append([]string{"Basic adaptation: OpenPost does not yet have a native creative model for this platform."}, plan.Warnings...)
		}
		return validateDestinationPlan(*plan, destination, policy, sources)
	})
}

type reviewReplacement struct {
	AccountID string        `json:"account_id"`
	Preview   string        `json:"preview,omitempty"`
	Segments  []SegmentPlan `json:"segments"`
}

type reviewResult struct {
	Approved     bool                `json:"approved"`
	Flags        []ReviewFlag        `json:"flags"`
	Replacements []reviewReplacement `json:"replacements"`
}

func (service *Service) review(
	ctx context.Context,
	input BuildInput,
	director DirectorPlan,
	destinations []DestinationPlan,
	defects []string,
) ([]ReviewFlag, []reviewReplacement, bool, error) {
	prompt, err := reviewerPrompt(input, director, destinations)
	if err != nil {
		return nil, nil, false, err
	}
	if len(defects) > 0 {
		prompt += "\nCheck these possible defects against the original source and locked choices. Replace affected segments if confirmed: " + strings.Join(defects, ", ")
	}
	result, err := generateValidated(ctx, service, "reviewer", "", ai.GenerateRequest{
		SystemPrompt: reviewerSystemPrompt, UserPrompt: prompt,
		ResponseSchema:  reviewerResponseSchema(input.Destinations, destinations),
		MaxOutputTokens: maxReviewOutputTokens, ReasoningEffort: ai.ReasoningEffortMedium,
	}, func(result *reviewResult) error {
		if result.Approved && len(result.Replacements) > 0 {
			return errors.New("approved review cannot include replacements")
		}
		return applyReviewReplacements(slices.Clone(destinations), result.Replacements, input.Destinations, sourceReferenceCatalogFor(input))
	})
	return result.Flags, result.Replacements, result.Approved, err
}

func (service *Service) recordGeneration(ctx context.Context, stage, accountID string, generated ai.GenerateResult, metrics generationMetrics) {
	if strings.TrimSpace(generated.Model) == "" {
		generated.Model = service.model
	}
	recordGeneration(ctx, stage, accountID, generated, metrics)
}

func applyReviewReplacements(
	plans []DestinationPlan,
	replacements []reviewReplacement,
	destinations []Destination,
	sources sourceReferenceCatalog,
) error {
	byAccount := make(map[string]int, len(plans))
	destinationByAccount := make(map[string]Destination, len(destinations))
	for index, plan := range plans {
		byAccount[plan.AccountID] = index
	}
	for _, destination := range destinations {
		destinationByAccount[destination.AccountID] = destination
	}
	seen := map[string]struct{}{}
	for _, replacement := range replacements {
		index, ok := byAccount[replacement.AccountID]
		if !ok {
			return fmt.Errorf("review replacement selected unknown account %q", replacement.AccountID)
		}
		if _, duplicate := seen[replacement.AccountID]; duplicate {
			return fmt.Errorf("review replacement repeated account %q", replacement.AccountID)
		}
		seen[replacement.AccountID] = struct{}{}
		plans[index].Segments = replacement.Segments
		if replacement.Preview != "" {
			plans[index].Preview = replacement.Preview
		}
		destination := destinationByAccount[replacement.AccountID]
		policy, _ := policyFor(destination.Platform)
		if err := validateDestinationPlan(plans[index], destination, policy, sources); err != nil {
			return fmt.Errorf("validate review replacement: %w", err)
		}
	}
	return nil
}

func partitionDestinations(destinations []Destination) ([]Destination, []SkippedDestination) {
	supported := make([]Destination, 0, len(destinations))
	skipped := make([]SkippedDestination, 0)
	for _, destination := range destinations {
		if _, ok := policyFor(destination.Platform); ok {
			supported = append(supported, destination)
			continue
		}
		skipped = append(skipped, SkippedDestination{
			AccountID: destination.AccountID,
			Platform:  destination.Platform,
			Reason:    "OpenPost does not have a native builder adapter for this platform yet.",
		})
	}
	return supported, skipped
}

type sourceReference struct {
	kind        string
	mimeType    string
	publishable bool
}

type sourceReferenceCatalog map[string]sourceReference

func sourceReferenceCatalogFor(input BuildInput) sourceReferenceCatalog {
	result := make(sourceReferenceCatalog, len(input.Sources)+1)
	for _, source := range generationSources(input) {
		result[source.ID] = sourceReference{
			kind:        strings.ToLower(strings.TrimSpace(source.Kind)),
			mimeType:    strings.ToLower(strings.TrimSpace(source.MIMEType)),
			publishable: source.Publishable,
		}
	}
	return result
}

// SetMemeProvider binds the same configured catalogue used by the editor.
func (service *Service) SetMemeProvider(provider memes.Provider) { service.memes = provider }
