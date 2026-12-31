package renditions

import (
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/textcards"
	"github.com/stretchr/testify/require"
)

func TestCompareRefusesRemovingDeliveredVariant(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name          string
		variantStatus string
		outputStatus  string
	}{
		{"published variant", models.RenditionStatusPublished, models.RenditionStatusPublished},
		{"publishing variant", models.RenditionStatusPublishing, models.RenditionStatusDraft},
		{"segment-level published", models.RenditionStatusFailed, models.RenditionStatusPublished},
		{"segment-level publishing", models.RenditionStatusScheduled, models.RenditionStatusPublishing},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			stored := &Post{
				Publication: models.Publication{ID: "pub-1", Status: models.PublicationStatusScheduled},
				Sources:     []Source{source("src-1", "Hello")},
				Variants: []Variant{
					{
						Rendition: models.Rendition{ID: "var-1", PublicationID: "pub-1", SocialAccountID: "acc-1", Platform: "x", Status: tc.variantStatus, SettingsJSON: "{}"},
						Outputs: []Output{{
							RenditionSegment: models.RenditionSegment{ID: "out-1", RenditionID: "var-1", PublicationSegmentID: "src-1", Body: "Hello", Status: tc.outputStatus, SettingsJSON: "{}", SourceOverridesJSON: "[]"},
						}},
					},
					{
						Rendition: models.Rendition{ID: "var-2", PublicationID: "pub-1", SocialAccountID: "acc-2", Platform: "bluesky", Status: models.RenditionStatusScheduled, SettingsJSON: "{}"},
						Outputs: []Output{{
							RenditionSegment: models.RenditionSegment{ID: "out-2", RenditionID: "var-2", PublicationSegmentID: "src-1", Body: "Hello", Status: models.RenditionStatusScheduled, SettingsJSON: "{}", SourceOverridesJSON: "[]"},
						}},
					},
				},
			}
			next := stored.Clone()
			next.Variants = []Variant{stored.Variants[1]}

			_, err := compare(stored, next, now)
			require.Error(t, err)
			var pubErr *publications.Error
			require.ErrorAs(t, err, &pubErr)
			require.Equal(t, publications.ErrorInvalidLifecycleState, pubErr.Category)
		})
	}
}

func TestCompareRefusesDeletingSourceUsedByDeliveredJoinedVariant(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC)
	own := "Custom part two"
	explicitOverrides, err := json.Marshal([]SourceOverride{{PublicationSegmentID: "src-2", BodyOverride: &own, MediaInherited: true}})
	require.NoError(t, err)

	for _, tc := range []struct {
		name      string
		overrides string
	}{
		{"implicit multi-source join", "[]"},
		{"explicit source_overrides", string(explicitOverrides)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			src1 := source("src-1", "Part one")
			src2 := source("src-2", "Part two")
			src1.CreatedAt, src2.CreatedAt = now, now
			stored := &Post{
				Publication: models.Publication{ID: "pub-1", Status: models.PublicationStatusScheduled},
				Sources:     []Source{src1, src2},
				Variants: []Variant{{
					Rendition: models.Rendition{ID: "var-1", PublicationID: "pub-1", SocialAccountID: "acc-1", Platform: "linkedin", Status: models.RenditionStatusPublished, SettingsJSON: "{}", CreatedAt: now, UpdatedAt: now},
					Outputs: []Output{{
						RenditionSegment: models.RenditionSegment{
							ID:                   "out-1",
							RenditionID:          "var-1",
							PublicationSegmentID: "src-1",
							SourceOverridesJSON:  tc.overrides,
							Body:                 "Part one\n\nPart two",
							Status:               models.RenditionStatusPublished,
							SettingsJSON:         "{}",
							CreatedAt:            now,
							UpdatedAt:            now,
						},
					}},
				}},
			}
			next := stored.Clone()
			// Delete src-2 while keeping src-1 (the output's primary PublicationSegmentID).
			next.Sources = []Source{stored.Sources[0]}

			_, err := compare(stored, next, now)
			require.Error(t, err)
			var pubErr *publications.Error
			require.ErrorAs(t, err, &pubErr)
			require.Equal(t, publications.ErrorInvalidLifecycleState, pubErr.Category)
		})
	}
}

func TestCompareAllowsRemovingSourceAddedAfterPartialDelivery(t *testing.T) {
	t.Parallel()
	t0 := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(time.Minute)
	t2 := t0.Add(2 * time.Minute)
	t3 := t0.Add(3 * time.Minute)

	// Step 1: Account 1 is live with a 1-part post (src-1); account 2 is still scheduled.
	src1 := source("src-1", "Part one")
	src1.CreatedAt, src1.UpdatedAt = t0, t0
	// Step 2: User adds a brand-new 2nd thread part (src-2) after delivery.
	src2 := source("src-2", "Part two added after partial delivery")
	src2.CreatedAt, src2.UpdatedAt = t2, t2

	stored := &Post{
		Publication: models.Publication{ID: "pub-1", Status: models.PublicationStatusScheduled},
		Sources:     []Source{src1, src2},
		Variants: []Variant{
			{
				// Even if the delivered variant row was reordered later (UpdatedAt = t3),
				// its frozen output's UpdatedAt remains t1 < src2.CreatedAt.
				Rendition: models.Rendition{ID: "var-1", PublicationID: "pub-1", SocialAccountID: "acc-1", Platform: "x", Status: models.RenditionStatusPublished, SettingsJSON: "{}", CreatedAt: t0, UpdatedAt: t3},
				Outputs: []Output{{
					RenditionSegment: models.RenditionSegment{
						ID:                   "out-1",
						RenditionID:          "var-1",
						PublicationSegmentID: "src-1",
						SourceOverridesJSON:  "[]",
						Body:                 "Part one",
						Status:               models.RenditionStatusPublished,
						SettingsJSON:         "{}",
						CreatedAt:            t0,
						UpdatedAt:            t1,
					},
				}},
			},
			{
				Rendition: models.Rendition{ID: "var-2", PublicationID: "pub-1", SocialAccountID: "acc-2", Platform: "bluesky", Status: models.RenditionStatusScheduled, SettingsJSON: "{}", CreatedAt: t0, UpdatedAt: t2},
				Outputs: []Output{
					{RenditionSegment: models.RenditionSegment{ID: "out-2a", RenditionID: "var-2", PublicationSegmentID: "src-1", Position: 0, Body: "Part one", Status: models.RenditionStatusScheduled, SettingsJSON: "{}", SourceOverridesJSON: "[]", CreatedAt: t0, UpdatedAt: t2}},
					{RenditionSegment: models.RenditionSegment{ID: "out-2b", RenditionID: "var-2", PublicationSegmentID: "src-2", Position: 1, Body: "Part two added after partial delivery", Status: models.RenditionStatusScheduled, SettingsJSON: "{}", SourceOverridesJSON: "[]", CreatedAt: t2, UpdatedAt: t2}},
				},
			},
		},
	}

	// Step 3: Removing the brand-new src-2 must succeed.
	nextRemoveS2 := stored.Clone()
	nextRemoveS2.Sources = []Source{src1}
	nextRemoveS2.Variants[1].Outputs = nextRemoveS2.Variants[1].Outputs[:1]
	_, err := compare(stored, nextRemoveS2, t3)
	require.NoError(t, err, "brand-new part added after partial delivery must stay removable")

	// Removing src-1 (which account 1 actually published) must still be refused.
	nextRemoveS1 := stored.Clone()
	nextRemoveS1.Sources = []Source{src2}
	_, err = compare(stored, nextRemoveS1, t3)
	require.Error(t, err)
	var pubErr *publications.Error
	require.ErrorAs(t, err, &pubErr)
	require.Equal(t, publications.ErrorInvalidLifecycleState, pubErr.Category)

	// A delivered joined output with partial source_overrides (only src-2 overridden)
	// still protects pre-delivery inherited src-3 while allowing removal of post-delivery src-4.
	src3 := source("src-3", "Inherited pre-delivery part")
	src3.CreatedAt, src3.UpdatedAt = t0, t0
	src4 := source("src-4", "Added after partial-override delivery")
	src4.CreatedAt, src4.UpdatedAt = t2, t2
	bodyTwo := "Custom two"
	partialJoined := &Post{
		Publication: models.Publication{ID: "pub-2", Status: models.PublicationStatusScheduled},
		Sources:     []Source{src1, src3, src4},
		Variants: []Variant{{
			Rendition: models.Rendition{ID: "var-j", PublicationID: "pub-2", SocialAccountID: "acc-j", Platform: "instagram", Status: models.RenditionStatusPublished, SettingsJSON: "{}", CreatedAt: t0, UpdatedAt: t1},
			Outputs: []Output{{
				RenditionSegment: models.RenditionSegment{
					ID:                   "out-j",
					RenditionID:          "var-j",
					PublicationSegmentID: "src-1",
					SourceOverridesJSON:  encodeSourceOverrides([]SourceOverride{{PublicationSegmentID: "src-2", BodyOverride: &bodyTwo, MediaInherited: true}}),
					Status:               models.RenditionStatusPublished,
					SettingsJSON:         "{}",
					CreatedAt:            t0,
					UpdatedAt:            t1,
				},
			}},
		}},
	}
	removePreDelivery := partialJoined.Clone()
	removePreDelivery.Sources = []Source{src1, src4}
	_, err = compare(partialJoined, removePreDelivery, t3)
	require.Error(t, err, "pre-delivery inherited source in partial-override join must stay protected")

	removePostDelivery := partialJoined.Clone()
	removePostDelivery.Sources = []Source{src1, src3}
	_, err = compare(partialJoined, removePostDelivery, t3)
	require.NoError(t, err, "post-delivery source on partial-override join must stay removable")
}

func TestAdoptPreservesNegativeCardDisplayOrderWithoutDuplicateZero(t *testing.T) {
	t.Parallel()
	// publicationcards.Service assigns cards negative DisplayOrder (index - len(images)),
	// while attachments start at 0, so Adopt preserves strictly ordered non-colliding rows.
	stored := Variant{
		Rendition: models.Rendition{ID: "var-1", SettingsJSON: "{}"},
		Outputs: []Output{{
			RenditionSegment: models.RenditionSegment{ID: "out-1", PublicationSegmentID: "src-1", SettingsJSON: "{}", SourceOverridesJSON: "[]"},
			Media: []models.RenditionSegmentMedia{
				{RenditionSegmentID: "out-1", MediaID: "card-1", Role: textcards.MediaRole, DisplayOrder: -1, SettingsJSON: "{}"},
				{RenditionSegmentID: "out-1", MediaID: "photo-1", Role: attachmentRole, DisplayOrder: 0, SettingsJSON: "{}"},
			},
		}},
	}
	next := Variant{
		Rendition: models.Rendition{SettingsJSON: "{}"},
		Outputs: []Output{{
			RenditionSegment: models.RenditionSegment{PublicationSegmentID: "src-1", SettingsJSON: "{}", SourceOverridesJSON: "[]"},
			Media: []models.RenditionSegmentMedia{
				{MediaID: "photo-1", Role: attachmentRole, DisplayOrder: 0, SettingsJSON: "{}"},
			},
		}},
	}
	next.Adopt(stored)
	require.Len(t, next.Outputs[0].Media, 2)
	require.Equal(t, []int{-1, 0}, []int{next.Outputs[0].Media[0].DisplayOrder, next.Outputs[0].Media[1].DisplayOrder})
}

func TestRenditionsAuthoringStateMachineProperties(t *testing.T) {
	t.Parallel()
	const sequences = 300
	const stepsPerSeq = 12
	baseNow := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)

	accounts := map[string]models.SocialAccount{
		"acc-x":        {ID: "acc-x", Platform: "x"},
		"acc-bluesky":  {ID: "acc-bluesky", Platform: "bluesky"},
		"acc-linkedin": {ID: "acc-linkedin", Platform: "linkedin"},
		"acc-ig":       {ID: "acc-ig", Platform: "instagram"},
	}
	accountIDs := []string{"acc-x", "acc-bluesky", "acc-linkedin", "acc-ig"}
	mediaCatalog := map[string]models.MediaAttachment{
		"m1": {ID: "m1", MimeType: "image/jpeg", Width: 1080, Height: 1080},
		"m2": {ID: "m2", MimeType: "image/jpeg", Width: 1080, Height: 1080},
		"m3": {ID: "m3", MimeType: "image/jpeg", Width: 1080, Height: 1080},
		"m4": {ID: "m4", MimeType: "image/jpeg", Width: 1080, Height: 1080},
	}
	mediaPool := []string{"m1", "m2", "m3", "m4"}
	// Memoize genuine capabilities.Resolve results by exact shape so 350
	// randomized sequences exercise real provider capability resolution in <150ms.
	type capKey struct {
		platform   string
		requested  string
		destSegs   int
		segSummary string
	}
	capCache := map[capKey]capabilities.ResolvedCapability{}
	resolveCap := func(account models.SocialAccount, input capabilities.ResolveInput) capabilities.ResolvedCapability {
		var sb [32]byte
		buf := sb[:0]
		for _, seg := range input.Segments {
			if seg.Body != "" {
				buf = append(buf, 'b')
			} else {
				buf = append(buf, '_')
			}
			buf = append(buf, byte('0'+min(len(seg.Media), 9)))
		}
		key := capKey{
			platform:   account.Platform,
			requested:  input.RequestedOutputProfile,
			destSegs:   input.DestinationSegmentCount,
			segSummary: string(buf),
		}
		if cached, ok := capCache[key]; ok {
			return cached
		}
		res := capabilities.Resolve(account.Platform, input)
		capCache[key] = res
		return res
	}

	makeAuthoring := func(post *Post) *Authoring {
		return &Authoring{
			Publication: &post.Publication,
			Sources:     post.Sources,
			Accounts:    accounts,
			Media:       mediaCatalog,
			Resolve:     resolveCap,
		}
	}

	for seed := uint64(1); seed <= sequences; seed++ {
		rng := rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15))
		now := baseNow

		// Start with 1..3 sources and 1..3 accounts.
		initSources := 1 + rng.IntN(3)
		post := &Post{
			Publication: models.Publication{ID: fmt.Sprintf("pub-%d", seed), Status: models.PublicationStatusDraft},
		}
		for i := range initSources {
			src := source(fmt.Sprintf("s%d", i+1), fmt.Sprintf("Body %d", i+1), mediaPool[rng.IntN(len(mediaPool))])
			src.Position = i
			src.PublicationID = post.Publication.ID
			src.CreatedAt = now
			src.UpdatedAt = now
			post.Sources = append(post.Sources, src)
		}
		auth := makeAuthoring(post)
		perm := rng.Perm(len(accountIDs))
		initAccounts := 1 + rng.IntN(3)
		var initInputs []VariantInput
		for i := range initAccounts {
			initInputs = append(initInputs, VariantInput{SocialAccountID: accountIDs[perm[i]]})
		}
		initVariants, err := auth.Variants(initInputs)
		require.NoError(t, err, "seed=%d", seed)
		for i := range initVariants {
			initVariants[i].ID = fmt.Sprintf("v-%d-%d", seed, i)
			initVariants[i].CreatedAt = now
			initVariants[i].UpdatedAt = now
			for j := range initVariants[i].Outputs {
				initVariants[i].Outputs[j].ID = fmt.Sprintf("o-%d-%d-%d", seed, i, j)
				initVariants[i].Outputs[j].RenditionID = initVariants[i].ID
				initVariants[i].Outputs[j].CreatedAt = now
				initVariants[i].Outputs[j].UpdatedAt = now
				for m := range initVariants[i].Outputs[j].Media {
					initVariants[i].Outputs[j].Media[m].RenditionSegmentID = initVariants[i].Outputs[j].ID
				}
			}
		}
		post.Variants = initVariants

		// Track delivered variants to enforce frozen-destination monotonicity.
		frozen := map[string]Variant{}
		nextSrcSeq := initSources + 1
		nextVarSeq := initAccounts

		assertFrozenUnchanged := func(step int) {
			for id, snap := range frozen {
				idx := slices.IndexFunc(post.Variants, func(v Variant) bool { return v.ID == id })
				require.GreaterOrEqual(t, idx, 0, "seed=%d step=%d: delivered variant %s vanished", seed, step, id)
				cur := post.Variants[idx]
				curNoPos, snapNoPos := cur, snap
				curNoPos.Position, snapNoPos.Position = 0, 0
				curNoPos.UpdatedAt, snapNoPos.UpdatedAt = time.Time{}, time.Time{}
				require.Equal(t, snapNoPos, curNoPos, "seed=%d step=%d: delivered variant %s mutated", seed, step, id)
			}
		}

		for step := range stepsPerSeq {
			now = now.Add(time.Minute)
			op := rng.IntN(7)
			switch op {
			case 0: // Edit canonical sources + Follow all non-delivered variants.
				beforePost := post.Clone()
				beforeAuth := makeAuthoring(beforePost)
				var inputs []SourceInput
				for _, s := range post.Sources {
					// Keep existing sources if any delivered variant uses them; otherwise allow drop.
					if len(post.Sources) > 1 && len(frozen) == 0 && rng.IntN(4) == 0 {
						continue
					}
					var m []MediaInput
					if rng.IntN(2) == 0 {
						mID := mediaPool[rng.IntN(len(mediaPool))]
						m = append(m, MediaInput{MediaID: mID, AltText: fmt.Sprintf("alt-%d-%d", step, len(inputs))})
					}
					inputs = append(inputs, SourceInput{
						ID:    s.ID,
						Body:  fmt.Sprintf("Edited %s step %d", s.ID, step),
						Media: m,
					})
				}
				if len(inputs) == 0 || (len(inputs) < 4 && rng.IntN(3) == 0) {
					inputs = append(inputs, SourceInput{
						ID:   fmt.Sprintf("s%d", nextSrcSeq),
						Body: fmt.Sprintf("Added %d", nextSrcSeq),
					})
					nextSrcSeq++
				}
				nextPost := post.Clone()
				newSources, err := nextPost.WriteSources(inputs, now)
				require.NoError(t, err, "seed=%d step=%d", seed, step)
				nextPost.Sources = newSources
				afterAuth := makeAuthoring(nextPost)
				for i, v := range nextPost.Variants {
					if v.Delivered() {
						continue
					}
					followed, err := afterAuth.Follow(beforeAuth, v)
					require.NoError(t, err, "seed=%d step=%d", seed, step)
					// ID preservation.
					require.Equal(t, v.ID, followed.ID, "seed=%d step=%d", seed, step)
					require.Equal(t, v.Position, followed.Position, "seed=%d step=%d", seed, step)
					// Follow idempotency: following again on unchanged content changes nothing.
					again, err := afterAuth.Follow(afterAuth, followed)
					require.NoError(t, err, "seed=%d step=%d", seed, step)
					require.Equal(t, followed.Body, again.Body, "seed=%d step=%d: Follow not idempotent (body)", seed, step)
					require.Equal(t, len(followed.Outputs), len(again.Outputs), "seed=%d step=%d: Follow not idempotent (outputs)", seed, step)
					for oi := range followed.Outputs {
						require.Equal(t, followed.Outputs[oi].Body, again.Outputs[oi].Body, "seed=%d step=%d", seed, step)
						require.Equal(t, followed.Outputs[oi].Media, again.Outputs[oi].Media, "seed=%d step=%d", seed, step)
					}
					nextPost.Variants[i] = followed
				}
				diff, err := compare(beforePost, nextPost, now)
				require.NoError(t, err, "seed=%d step=%d", seed, step)
				for id := range frozen {
					require.NotContains(t, diff.altered, id, "seed=%d step=%d: delivered variant %s must never be marked altered", seed, step, id)
				}
				post = nextPost

			case 1: // Replace variants (keeping all delivered variants, permuting positions, adding/editing).
				beforePost := post.Clone()
				afterAuth := makeAuthoring(beforePost)
				var inputs []VariantInput
				included := map[string]bool{}
				for _, v := range post.Variants {
					if v.Delivered() || rng.IntN(3) != 0 {
						included[v.SocialAccountID] = true
						vi := VariantInput{SocialAccountID: v.SocialAccountID}
						if len(post.Sources) >= 2 && (v.Platform == "linkedin" || v.Platform == "instagram") && rng.IntN(2) == 0 {
							// Build shuffled SourceOverrides and verify permutation invariance.
							own0 := fmt.Sprintf("Override %d", step)
							overrides := []SourceOverride{
								{PublicationSegmentID: post.Sources[0].ID, BodyOverride: &own0, MediaInherited: false, Media: []MediaInput{{MediaID: "m1", AltText: "first-alt"}}},
								{PublicationSegmentID: post.Sources[1].ID, MediaInherited: false, Media: []MediaInput{{MediaID: "m1", AltText: "second-alt"}, {MediaID: "m2", AltText: "m2-alt"}}},
							}
							vi.Segments = []OutputInput{{
								PublicationSegmentID: post.Sources[0].ID,
								SourceOverrides:      overrides,
							}}
						}
						inputs = append(inputs, vi)
					}
				}
				for _, accID := range accountIDs {
					if !included[accID] && rng.IntN(3) == 0 {
						inputs = append(inputs, VariantInput{SocialAccountID: accID})
					}
				}
				if len(inputs) == 0 {
					inputs = append(inputs, VariantInput{SocialAccountID: accountIDs[0]})
				}
				rng.Shuffle(len(inputs), func(i, j int) { inputs[i], inputs[j] = inputs[j], inputs[i] })
				derived, err := afterAuth.Variants(inputs)
				require.NoError(t, err, "seed=%d step=%d", seed, step)

				nextPost := post.Clone()
				prevIDs := map[string]string{}
				for _, v := range beforePost.Variants {
					prevIDs[v.SocialAccountID] = v.ID
				}
				require.NoError(t, nextPost.Replace(derived, accounts), "seed=%d step=%d", seed, step)
				for i := range nextPost.Variants {
					require.Equal(t, i, nextPost.Variants[i].Position, "seed=%d step=%d: position must match input order", seed, step)
					if oldID, ok := prevIDs[nextPost.Variants[i].SocialAccountID]; ok {
						require.Equal(t, oldID, nextPost.Variants[i].ID, "seed=%d step=%d: Replace lost variant ID", seed, step)
					} else {
						nextVarSeq++
						nextPost.Variants[i].ID = fmt.Sprintf("v-%d-%d", seed, nextVarSeq)
						nextPost.Variants[i].CreatedAt = now
					}
					for j := range nextPost.Variants[i].Outputs {
						if nextPost.Variants[i].Outputs[j].ID == "" {
							nextPost.Variants[i].Outputs[j].ID = fmt.Sprintf("o-%d-%d-%d-%d", seed, step, i, j)
							nextPost.Variants[i].Outputs[j].CreatedAt = now
						}
						nextPost.Variants[i].Outputs[j].RenditionID = nextPost.Variants[i].ID
						for m := range nextPost.Variants[i].Outputs[j].Media {
							nextPost.Variants[i].Outputs[j].Media[m].RenditionSegmentID = nextPost.Variants[i].Outputs[j].ID
						}
					}
				}
				diff, err := compare(beforePost, nextPost, now)
				require.NoError(t, err, "seed=%d step=%d", seed, step)
				for id := range frozen {
					require.NotContains(t, diff.altered, id, "seed=%d step=%d: delivered variant %s must never be marked altered", seed, step, id)
				}
				post = nextPost

			case 2: // Merge one account (new or existing, possibly delivered).
				beforePost := post.Clone()
				afterAuth := makeAuthoring(beforePost)
				accID := accountIDs[rng.IntN(len(accountIDs))]
				v, err := afterAuth.Variant(VariantInput{SocialAccountID: accID, Body: fmt.Sprintf("Merged %d", step)})
				require.NoError(t, err, "seed=%d step=%d", seed, step)
				nextPost := post.Clone()
				nextPost.Merge([]Variant{v}, accounts)
				for i := range nextPost.Variants {
					if nextPost.Variants[i].ID == "" {
						nextVarSeq++
						nextPost.Variants[i].ID = fmt.Sprintf("v-%d-%d", seed, nextVarSeq)
						nextPost.Variants[i].CreatedAt = now
					}
					for j := range nextPost.Variants[i].Outputs {
						if nextPost.Variants[i].Outputs[j].ID == "" {
							nextPost.Variants[i].Outputs[j].ID = fmt.Sprintf("om-%d-%d-%d", seed, step, j)
							nextPost.Variants[i].Outputs[j].CreatedAt = now
						}
						nextPost.Variants[i].Outputs[j].RenditionID = nextPost.Variants[i].ID
						for m := range nextPost.Variants[i].Outputs[j].Media {
							nextPost.Variants[i].Outputs[j].Media[m].RenditionSegmentID = nextPost.Variants[i].Outputs[j].ID
						}
					}
				}
				diff, err := compare(beforePost, nextPost, now)
				require.NoError(t, err, "seed=%d step=%d", seed, step)
				for id := range frozen {
					require.NotContains(t, diff.altered, id, "seed=%d step=%d: delivered variant %s must never be marked altered", seed, step, id)
				}
				post = nextPost

			case 3: // Mark a random non-delivered variant as delivered (published or publishing).
				idx := rng.IntN(len(post.Variants))
				if !post.Variants[idx].Delivered() {
					if rng.IntN(2) == 0 {
						post.Variants[idx].Status = models.RenditionStatusPublished
					} else {
						post.Variants[idx].Status = models.RenditionStatusPublishing
					}
					if len(post.Variants[idx].Outputs) > 0 && rng.IntN(2) == 0 {
						post.Variants[idx].Outputs[0].Status = post.Variants[idx].Status
					}
					// Snapshot deep copy for monotonicity check.
					snap := post.Variants[idx]
					snap.Outputs = slices.Clone(snap.Outputs)
					for oi := range snap.Outputs {
						snap.Outputs[oi].Media = slices.Clone(snap.Outputs[oi].Media)
					}
					frozen[snap.ID] = snap
				}

			case 4: // Adversarial: attempt to remove a delivered variant via Replace AND compare.
				if len(frozen) > 0 {
					frozenIDs := make([]string, 0, len(frozen))
					for id := range frozen {
						frozenIDs = append(frozenIDs, id)
					}
					slices.Sort(frozenIDs)
					targetID := frozenIDs[rng.IntN(len(frozenIDs))]
					nextPost := post.Clone()
					filtered := make([]Variant, 0, len(post.Variants)-1)
					for _, v := range post.Variants {
						if v.ID != targetID {
							filtered = append(filtered, v)
						}
					}
					// Replace must refuse removing delivered variant.
					attemptReplace := post.Clone()
					require.Error(t, attemptReplace.Replace(filtered, accounts), "seed=%d step=%d: Replace allowed removing delivered variant", seed, step)
					// compare must ALSO refuse removing delivered variant directly.
					nextPost.Variants = filtered
					_, err := compare(post, nextPost, now)
					require.Error(t, err, "seed=%d step=%d: compare allowed removing delivered variant", seed, step)
				}

			case 5: // Adversarial: deleting a source used by a delivered variant fails, while a brand-new post-delivery source stays removable.
				if len(frozen) > 0 && len(post.Sources) >= 2 {
					frozenIDs := make([]string, 0, len(frozen))
					for id := range frozen {
						frozenIDs = append(frozenIDs, id)
					}
					slices.Sort(frozenIDs)
					deliv := frozen[frozenIDs[rng.IntN(len(frozenIDs))]]

					var usedID string
					if len(deliv.Outputs) > 0 {
						usedID = deliv.Outputs[0].PublicationSegmentID
						if overrides := ReadSourceOverrides(deliv.Outputs[0].SourceOverridesJSON); len(overrides) > 0 {
							usedID = overrides[len(overrides)-1].PublicationSegmentID
						} else if joins(len(deliv.Outputs), len(post.Sources)) {
							cutoff := deliv.Outputs[0].UpdatedAt
							if cutoff.IsZero() {
								cutoff = deliv.Outputs[0].CreatedAt
							}
							for i := len(post.Sources) - 1; i >= 0; i-- {
								if cutoff.IsZero() || post.Sources[i].CreatedAt.IsZero() || !post.Sources[i].CreatedAt.After(cutoff) {
									usedID = post.Sources[i].ID
									break
								}
							}
						}
					}
					if usedID != "" {
						nextPost := post.Clone()
						nextPost.Sources = slices.DeleteFunc(slices.Clone(post.Sources), func(s Source) bool { return s.ID == usedID })
						_, err := compare(post, nextPost, now)
						require.Error(t, err, "seed=%d step=%d: compare allowed removing source %s used by delivered variant %s", seed, step, usedID, deliv.ID)
					}

					// Adding a brand-new source after delivery and then removing it must succeed.
					postWithExtra := post.Clone()
					extra := source(fmt.Sprintf("extra-%d-%d", seed, step), "Added after delivery")
					extra.Position = len(postWithExtra.Sources)
					extra.PublicationID = postWithExtra.Publication.ID
					extra.CreatedAt = now.Add(time.Second)
					extra.UpdatedAt = extra.CreatedAt
					postWithExtra.Sources = append(postWithExtra.Sources, extra)
					backToPost := postWithExtra.Clone()
					backToPost.Sources = backToPost.Sources[:len(backToPost.Sources)-1]
					_, err := compare(postWithExtra, backToPost, now.Add(2*time.Second))
					require.NoError(t, err, "seed=%d step=%d: removing a source added after delivery must succeed", seed, step)
				}

			case 6: // Check permutation invariance & canonical first-occurrence uniqueMedia metadata on joined outputs.
				if len(post.Sources) >= 2 {
					auth := makeAuthoring(post)
					overrides := make([]SourceOverride, len(post.Sources))
					for i, s := range post.Sources {
						body := fmt.Sprintf("Body-%d-%d", step, i)
						overrides[i] = SourceOverride{
							PublicationSegmentID: s.ID,
							BodyOverride:         &body,
							MediaInherited:       false,
							Media: []MediaInput{
								{MediaID: "m1", AltText: fmt.Sprintf("alt-from-%d", i)},
								{MediaID: mediaPool[i%len(mediaPool)], AltText: fmt.Sprintf("unique-%d", i)},
							},
						}
					}
					in1 := OutputInput{PublicationSegmentID: post.Sources[0].ID, SourceOverrides: slices.Clone(overrides)}
					res1, err := auth.resolveSourceOverrides(in1)
					require.NoError(t, err, "seed=%d step=%d", seed, step)

					shuffled := slices.Clone(overrides)
					rng.Shuffle(len(shuffled), func(i, j int) { shuffled[i], shuffled[j] = shuffled[j], shuffled[i] })
					in2 := OutputInput{PublicationSegmentID: post.Sources[0].ID, SourceOverrides: shuffled}
					res2, err := auth.resolveSourceOverrides(in2)
					require.NoError(t, err, "seed=%d step=%d", seed, step)

					require.Equal(t, res1.Body, res2.Body, "seed=%d step=%d: SourceOverrides not permutation-invariant (body)", seed, step)
					require.Equal(t, res1.Media, res2.Media, "seed=%d step=%d: SourceOverrides not permutation-invariant (media)", seed, step)
					require.Equal(t, *res1.MediaInherited, *res2.MediaInherited, "seed=%d step=%d", seed, step)
					require.NotEmpty(t, res1.Media)
					require.Equal(t, "m1", res1.Media[0].MediaID)
					require.Equal(t, "alt-from-0", res1.Media[0].AltText, "first canonical source must retain duplicate media metadata")
				}
			}
			assertFrozenUnchanged(step)
		}
	}
}

func FuzzResolveSourceOverrides(f *testing.F) {
	f.Add("First", "Second", "Third", "Alt A", "Alt B", true, false, true, false)
	f.Add("  One  ", "", "  Three  ", "", "Explicit", false, true, false, true)
	f.Add("🚀 Hi", "👨‍👩‍👧‍👦 Team", "مرحبا", "emoji", "rtl", true, true, false, false)
	f.Add("", "", "", "a", "b", false, false, true, true)

	f.Fuzz(func(t *testing.T, b1, b2, b3, o1, o2 string, hasO1, hasO2, inh1, inh2 bool) {
		if !utf8.ValidString(b1) || !utf8.ValidString(b2) || !utf8.ValidString(b3) || !utf8.ValidString(o1) || !utf8.ValidString(o2) {
			return
		}
		sources := []Source{
			source("s1", b1, "m1", "m2"),
			source("s2", b2, "m2", "m3"),
			source("s3", b3, "m1"),
		}
		sources[0].Media[0].AltText = "src1-m1"
		sources[0].Media[1].AltText = "src1-m2"
		sources[1].Media[0].AltText = "src2-m2"
		sources[1].Media[1].AltText = "src2-m3"
		sources[2].Media[0].AltText = "src3-m1"

		auth := authoringFor("linkedin", sources...)
		var ov1, ov2 *string
		if hasO1 {
			v := o1
			ov1 = &v
		}
		if hasO2 {
			v := o2
			ov2 = &v
		}

		overrides := []SourceOverride{
			{
				PublicationSegmentID: "s1",
				BodyOverride:         ov1,
				MediaInherited:       inh1,
				Media:                []MediaInput{{MediaID: "m2", AltText: "ov1-m2"}, {MediaID: "m4", AltText: "ov1-m4"}},
			},
			{
				PublicationSegmentID: "s2",
				BodyOverride:         ov2,
				MediaInherited:       inh2,
				Media:                []MediaInput{{MediaID: "m2", AltText: "ov2-m2"}, {MediaID: "m1", AltText: "ov2-m1"}},
			},
		}

		resA, errA := auth.resolveSourceOverrides(OutputInput{
			PublicationSegmentID: "s1",
			SourceOverrides:      slices.Clone(overrides),
		})
		resB, errB := auth.resolveSourceOverrides(OutputInput{
			PublicationSegmentID: "s1",
			SourceOverrides:      []SourceOverride{overrides[1], overrides[0]},
		})
		if (errA == nil) != (errB == nil) {
			t.Fatalf("permutation changed error presence: errA=%v errB=%v", errA, errB)
		}
		if errA != nil {
			return
		}
		if resA.Body != resB.Body {
			t.Fatalf("permutation changed joined body: %q vs %q", resA.Body, resB.Body)
		}
		if !reflect.DeepEqual(resA.Media, resB.Media) {
			t.Fatalf("permutation changed joined media: %+v vs %+v", resA.Media, resB.Media)
		}
		if *resA.MediaInherited != *resB.MediaInherited {
			t.Fatalf("permutation changed MediaInherited")
		}
		// Check deduplication & inherited override cleanup.
		seen := map[string]bool{}
		for _, item := range resA.Media {
			if seen[item.MediaID] {
				t.Fatalf("duplicate media ID %q in resolved output", item.MediaID)
			}
			seen[item.MediaID] = true
		}
		for _, ov := range resA.SourceOverrides {
			if ov.MediaInherited && ov.Media != nil {
				t.Fatalf("inherited source override must clear explicit Media")
			}
		}

		// Duplicate source overrides and unknown source IDs must always be rejected.
		if _, err := auth.resolveSourceOverrides(OutputInput{
			PublicationSegmentID: "s1",
			SourceOverrides:      []SourceOverride{overrides[0], overrides[0]},
		}); err == nil {
			t.Fatalf("duplicate source override must fail")
		}
		if _, err := auth.resolveSourceOverrides(OutputInput{
			PublicationSegmentID: "s1",
			SourceOverrides:      []SourceOverride{{PublicationSegmentID: "unknown-id", MediaInherited: true}},
		}); err == nil {
			t.Fatalf("unknown source override must fail")
		}
	})
}
