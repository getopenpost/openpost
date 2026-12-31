package lifecycle_test

import (
	"fmt"
	"math/rand/v2"
	"testing"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type renditionSpec struct {
	status         string
	errorCode      string
	errorRetryable bool
	jobKind        string // "none", "pending_future", "pending_due", "processing", "excluded_due"
}

func oraclePublicationState(specs []renditionSpec, sharedJobKind string) (status string, unsettled bool) {
	allPublished := len(specs) > 0
	hasPublishing := false
	hasFailed := false

	sharedDue := sharedJobKind == "pending_due" || sharedJobKind == "processing"
	sharedQueued := sharedJobKind != "none" && sharedJobKind != ""

	for _, r := range specs {
		allPublished = allPublished && r.status == models.RenditionStatusPublished
		ownDue := r.jobKind == "pending_due" || r.jobKind == "processing"
		ownQueued := r.jobKind != "none" && r.jobKind != ""
		due := ownDue || sharedDue
		queued := ownQueued || sharedQueued

		switch r.status {
		case models.RenditionStatusFailed:
			hasFailed = true
			unsettled = unsettled || (r.errorRetryable && queued)
		case models.RenditionStatusPublishing:
			hasPublishing = true
			unsettled = unsettled || r.errorCode != deliveryfailure.CodeTikTokInbox
		case models.RenditionStatusScheduled:
			if due {
				hasPublishing = true
				unsettled = true
			}
		}
	}

	switch {
	case allPublished:
		status = models.PublicationStatusPublished
	case hasPublishing:
		status = models.PublicationStatusPublishing
	case hasFailed:
		status = models.PublicationStatusFailed
	default:
		status = models.PublicationStatusScheduled
	}
	return status, unsettled
}

func TestLifecycleStatusLatticeAndCorrectableTargets(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	t.Run("LoadPublicationStateLattice", func(t *testing.T) {
		testLoadPublicationStateLatticeProperties(t, db)
	})
	t.Run("CorrectableTargetsSoundness", func(t *testing.T) {
		testCorrectableTargetsAndNotSafeToSendAgainSoundness(t, db)
	})
}

func testLoadPublicationStateLatticeProperties(t *testing.T, db *bun.DB) {
	ctx := t.Context()
	now := time.Now().UTC()

	_, err := db.NewInsert().Model(&models.User{ID: "user", Email: "lattice@example.test"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws", Name: "Workspace"}).Exec(ctx)
	require.NoError(t, err)

	accounts := make([]models.SocialAccount, 4)
	for i := range 4 {
		id := fmt.Sprintf("acc-%d", i)
		accounts[i] = models.SocialAccount{
			ID: id, WorkspaceID: "ws", Slug: id, Platform: "x", AccountID: "p-" + id,
			AccountUsername: id, AccessTokenEnc: []byte("tok"), IsActive: true, CapabilityState: "{}",
		}
	}
	_, err = db.NewInsert().Model(&accounts).Exec(ctx)
	require.NoError(t, err)

	// Exhaustive 1-rendition lattice cases across every status, retry/inbox flag, and job state.
	singleSpecs := []renditionSpec{
		{status: models.RenditionStatusDraft, jobKind: "none"},
		{status: models.RenditionStatusScheduled, jobKind: "none"},
		{status: models.RenditionStatusScheduled, jobKind: "pending_future"},
		{status: models.RenditionStatusScheduled, jobKind: "pending_due"},
		{status: models.RenditionStatusScheduled, jobKind: "processing"},
		{status: models.RenditionStatusScheduled, jobKind: "excluded_due"},
		{status: models.RenditionStatusPublishing, jobKind: "none"},
		{status: models.RenditionStatusPublishing, errorCode: deliveryfailure.CodeTikTokInbox, jobKind: "none"},
		{status: models.RenditionStatusPublished, jobKind: "none"},
		{status: models.RenditionStatusFailed, errorRetryable: false, jobKind: "none"},
		{status: models.RenditionStatusFailed, errorRetryable: false, jobKind: "pending_future"},
		{status: models.RenditionStatusFailed, errorRetryable: true, jobKind: "none"},
		{status: models.RenditionStatusFailed, errorRetryable: true, jobKind: "pending_future"},
		{status: models.RenditionStatusFailed, errorRetryable: true, jobKind: "pending_due"},
		{status: models.RenditionStatusFailed, errorRetryable: true, jobKind: "excluded_due"},
	}

	type testCase struct {
		name          string
		pubID         string
		excludeJobID  string
		specs         []renditionSpec
		sharedJobKind string
	}
	cases := make([]testCase, 0, 1+len(singleSpecs)+8+45)
	cases = append(cases, testCase{name: "empty-0-renditions", specs: nil, sharedJobKind: "none"})
	for i, s := range singleSpecs {
		cases = append(cases, testCase{name: fmt.Sprintf("single-%d", i), specs: []renditionSpec{s}, sharedJobKind: "none"})
	}
	for _, shared := range []string{"pending_future", "pending_due", "processing", "excluded_due"} {
		cases = append(cases,
			testCase{name: "shared-scheduled-" + shared, specs: []renditionSpec{{status: models.RenditionStatusScheduled, jobKind: "none"}}, sharedJobKind: shared},
			testCase{name: "shared-failed-retryable-" + shared, specs: []renditionSpec{{status: models.RenditionStatusFailed, errorRetryable: true, jobKind: "none"}}, sharedJobKind: shared},
		)
	}
	rng := rand.New(rand.NewPCG(42, 0x123456789abcdef))
	for i := range 45 {
		n := 2 + rng.IntN(3)
		specs := make([]renditionSpec, n)
		for j := range n {
			specs[j] = singleSpecs[rng.IntN(len(singleSpecs))]
		}
		sharedChoices := []string{"none", "none", "none", "pending_future", "pending_due"}
		cases = append(cases, testCase{
			name:          fmt.Sprintf("rand-%d", i),
			specs:         specs,
			sharedJobKind: sharedChoices[rng.IntN(len(sharedChoices))],
		})
	}

	// Bulk-insert all test fixtures in 3 batch statements to stay well under 200ms.
	pubs := make([]models.Publication, 0, len(cases))
	var renditions []models.Rendition
	var jobs []models.Job

	appendJob := func(pubID, excludeJobID, jobID, renditionID, kind string) {
		if kind == "none" || kind == "" {
			return
		}
		status := jobregistry.StatusPending
		runAt := now.Add(time.Hour)
		switch kind {
		case "pending_due", "excluded_due":
			runAt = now.Add(-time.Minute)
		case "processing":
			status = jobregistry.StatusProcessing
			runAt = now.Add(-time.Minute)
		}
		if kind == "excluded_due" {
			jobID = excludeJobID
		}
		payload := fmt.Sprintf(`{"publication_id":%q}`, pubID)
		if renditionID != "" {
			payload = fmt.Sprintf(`{"publication_id":%q,"rendition_id":%q}`, pubID, renditionID)
		}
		jobs = append(jobs, models.Job{
			ID: jobID, Type: jobregistry.TypePublishPublication, ScopeID: pubID,
			Payload: payload, Status: status, RunAt: runAt, MaxAttempts: 3,
		})
	}

	for ci := range cases {
		tc := &cases[ci]
		tc.pubID = fmt.Sprintf("pub-lat-%d", ci)
		tc.excludeJobID = fmt.Sprintf("excl-%d", ci)
		pubs = append(pubs, models.Publication{
			ID: tc.pubID, WorkspaceID: "ws", CreatedByID: "user", Title: tc.name,
			SourceContent: "x", MetadataJSON: "{}", ReleasePlanJSON: "{}",
		})
		excludedUsed := false
		for ri := range tc.specs {
			if tc.specs[ri].jobKind == "excluded_due" {
				if excludedUsed {
					tc.specs[ri].jobKind = "pending_due"
				}
				excludedUsed = true
			}
			spec := tc.specs[ri]
			rID := fmt.Sprintf("r-%d-%d", ci, ri)
			renditions = append(renditions, models.Rendition{
				ID: rID, PublicationID: tc.pubID, SocialAccountID: fmt.Sprintf("acc-%d", ri),
				TargetKey: fmt.Sprintf("x:acc-%d", ri), Position: ri,
				Status: spec.status, ErrorCode: spec.errorCode, ErrorRetryable: spec.errorRetryable,
				SettingsJSON: "{}",
			})
			appendJob(tc.pubID, tc.excludeJobID, fmt.Sprintf("job-%d-%d", ci, ri), rID, spec.jobKind)
		}
		if tc.sharedJobKind == "excluded_due" && excludedUsed {
			tc.sharedJobKind = "pending_due"
		}
		appendJob(tc.pubID, tc.excludeJobID, fmt.Sprintf("job-shared-%d", ci), "", tc.sharedJobKind)
	}

	_, err = db.NewInsert().Model(&pubs).Exec(ctx)
	require.NoError(t, err)
	if len(renditions) > 0 {
		_, err = db.NewInsert().Model(&renditions).Exec(ctx)
		require.NoError(t, err)
	}
	if len(jobs) > 0 {
		_, err = db.NewInsert().Model(&jobs).Exec(ctx)
		require.NoError(t, err)
	}

	for _, tc := range cases {
		got, err := lifecycle.LoadPublicationState(ctx, db, tc.pubID, tc.excludeJobID)
		require.NoError(t, err, tc.name)

		wantStatus, wantUnsettled := oraclePublicationState(tc.specs, tc.sharedJobKind)
		require.Equal(t, wantStatus, got.Status, "case=%s specs=%+v shared=%s", tc.name, tc.specs, tc.sharedJobKind)
		require.Equal(t, wantUnsettled, got.Unsettled, "case=%s specs=%+v shared=%s", tc.name, tc.specs, tc.sharedJobKind)

		if got.Status == models.PublicationStatusPublished {
			require.NotEmpty(t, got.Renditions, tc.name)
			require.False(t, got.Unsettled, "fully published post must be settled (%s)", tc.name)
		}
		if len(got.Renditions) == 0 {
			require.Equal(t, models.PublicationStatusScheduled, got.Status)
			require.False(t, got.Unsettled)
		}
	}
}

func testCorrectableTargetsAndNotSafeToSendAgainSoundness(t *testing.T, db *bun.DB) {
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)

	_, err := db.NewInsert().Model(&models.User{ID: "user-c", Email: "corr@example.test"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-c", Name: "Workspace"}).Exec(ctx)
	require.NoError(t, err)

	origPubID := "pub-orig"
	_, err = db.NewInsert().Model(&models.Publication{
		ID: origPubID, WorkspaceID: "ws-c", CreatedByID: "user-c", Title: "Original",
		SourceContent: "Original", Status: models.PublicationStatusFailed, MetadataJSON: "{}", ReleasePlanJSON: "{}",
	}).Exec(ctx)
	require.NoError(t, err)

	pubSegments := []models.PublicationSegment{
		{ID: "pseg-0", PublicationID: origPubID, Position: 0, Body: "part 1", SettingsJSON: "{}"},
		{ID: "pseg-1", PublicationID: origPubID, Position: 1, Body: "part 2", SettingsJSON: "{}"},
	}
	_, err = db.NewInsert().Model(&pubSegments).Exec(ctx)
	require.NoError(t, err)

	renditionStatuses := []string{
		models.RenditionStatusDraft,
		models.RenditionStatusScheduled,
		models.RenditionStatusPublishing,
		models.RenditionStatusPublished,
		models.RenditionStatusFailed,
	}
	segmentStatuses := []string{
		models.RenditionStatusFailed,
		models.RenditionStatusReady,
		models.RenditionStatusPublished,
	}
	deliveryStates := []string{
		"",
		providerwrite.DeliveryQueued,
		providerwrite.DeliveryRejected,
		providerwrite.DeliverySubmitted,
		providerwrite.DeliveryProcessing,
		providerwrite.DeliveryAwaitingUser,
		providerwrite.DeliveryProviderScheduled,
		providerwrite.DeliveryLive,
		providerwrite.DeliveryAmbiguous,
		providerwrite.DeliveryManualResolution,
	}
	type retrySpec struct {
		retryable bool
		retryAt   time.Time
	}
	retryWindows := []retrySpec{
		{retryable: false},
		{retryable: true},
		{retryable: true, retryAt: now.Add(-time.Minute)},
		{retryable: true, retryAt: now.Add(time.Minute)},
	}

	type targetCase struct {
		target           lifecycle.Target
		renditionStatus  string
		segPublished     bool
		deliveryState    string
		retryable        bool
		retryAt          time.Time
		wantCorrectable  bool
		wantSafeToResend bool
	}

	var allCases []targetCase
	var accounts []models.SocialAccount
	var renditions []models.Rendition
	var segments []models.RenditionSegment
	var attempts []models.ProviderWriteAttempt
	var deliveries []models.ProviderDelivery

	addCase := func(rStatus, segStatus, dState string, rw retrySpec) {
		idx := len(allCases)
		accID := fmt.Sprintf("cacc-%d", idx)
		targetKey := fmt.Sprintf("x:%s", accID)
		rID := fmt.Sprintf("cr-%d", idx)
		accounts = append(accounts, models.SocialAccount{
			ID: accID, WorkspaceID: "ws-c", Slug: accID, Platform: "x", AccountID: "p-" + accID,
			AccountUsername: accID, AccessTokenEnc: []byte("tok"), IsActive: true, CapabilityState: "{}",
		})
		renditions = append(renditions, models.Rendition{
			ID: rID, PublicationID: origPubID, SocialAccountID: accID, TargetKey: targetKey,
			Platform: "x", Position: idx, Status: rStatus, ErrorRetryable: rw.retryable,
			ErrorRetryAt: rw.retryAt, SettingsJSON: "{}",
		})
		for pos, st := range []string{segStatus, models.RenditionStatusFailed} {
			segments = append(segments, models.RenditionSegment{
				ID: fmt.Sprintf("cseg-%d-%d", idx, pos), RenditionID: rID,
				PublicationSegmentID: pubSegments[pos].ID,
				Position:             pos, Body: "part", Status: st, SettingsJSON: "{}", SourceOverridesJSON: "[]",
			})
		}
		if dState != "" {
			attemptID := fmt.Sprintf("catt-%d", idx)
			attempts = append(attempts, models.ProviderWriteAttempt{
				ID: attemptID, OperationID: fmt.Sprintf("cop-%d", idx), AttemptNumber: 1,
				WorkspaceID: "ws-c", SocialAccountID: accID, TargetKey: targetKey, Provider: "x",
				Operation: "publish", PayloadFingerprint: "sha256:" + attemptID,
				Status: providerwrite.StatusPrepared, SubmissionState: string(platform.PublishSubmissionNotSent),
				RetrySafety: string(platform.PublishRetryNever),
			})
			deliveries = append(deliveries, models.ProviderDelivery{
				ID: fmt.Sprintf("cdel-%d", idx), WorkspaceID: "ws-c", PublicationID: origPubID,
				RenditionID: rID, SocialAccountID: accID, TargetKey: targetKey, Provider: "x",
				State: dState, RetrySafety: string(platform.PublishRetryNever),
				CurrentAttemptID: attemptID, CurrentAttemptNumber: 1, CurrentAttemptCreatedAt: now,
			})
		}

		unsafeDelivery := dState != "" && dState != providerwrite.DeliveryQueued && dState != providerwrite.DeliveryRejected
		segPub := segStatus == models.RenditionStatusPublished
		safeToResend := rStatus == models.RenditionStatusFailed && !segPub && !unsafeDelivery
		futureRetry := rw.retryable && !rw.retryAt.IsZero() && rw.retryAt.After(now)
		correctable := safeToResend && !futureRetry

		allCases = append(allCases, targetCase{
			target:           lifecycle.Target{SocialAccountID: accID, TargetKey: targetKey},
			renditionStatus:  rStatus,
			segPublished:     segPub,
			deliveryState:    dState,
			retryable:        rw.retryable,
			retryAt:          rw.retryAt,
			wantCorrectable:  correctable,
			wantSafeToResend: safeToResend,
		})
	}

	for _, rStatus := range renditionStatuses {
		if rStatus != models.RenditionStatusFailed {
			addCase(rStatus, models.RenditionStatusFailed, "", retryWindows[0])
			addCase(rStatus, models.RenditionStatusFailed, providerwrite.DeliveryRejected, retryWindows[0])
		}
	}
	for _, segStatus := range segmentStatuses {
		for _, dState := range deliveryStates {
			for _, rw := range retryWindows {
				addCase(models.RenditionStatusFailed, segStatus, dState, rw)
			}
		}
	}

	_, err = db.NewInsert().Model(&accounts).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&renditions).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&segments).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&attempts).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&deliveries).Exec(ctx)
	require.NoError(t, err)

	gotTargets, err := lifecycle.CorrectableTargets(ctx, db, origPubID, now)
	require.NoError(t, err)

	for _, tc := range allCases {
		got := gotTargets[tc.target]
		require.Equal(t, tc.wantCorrectable, got,
			"target=%+v status=%s segPub=%t delivery=%q retryable=%t retryAt=%v",
			tc.target, tc.renditionStatus, tc.segPublished, tc.deliveryState, tc.retryable, tc.retryAt)
		if got {
			require.Equal(t, models.RenditionStatusFailed, tc.renditionStatus)
			require.False(t, tc.segPublished)
			require.Contains(t, []string{"", providerwrite.DeliveryQueued, providerwrite.DeliveryRejected}, tc.deliveryState)
			require.False(t, tc.retryable && !tc.retryAt.IsZero() && tc.retryAt.After(now))
		}
	}

	// Verify RequireNotAlreadySent recursively across a 2-hop correction chain:
	// pub-orig <- pub-hop1 <- pub-hop2.
	hop1ID := "pub-hop1"
	var corrPubs []models.Publication
	var corrRenditions []models.Rendition
	corrPubs = append(corrPubs, models.Publication{
		ID: hop1ID, WorkspaceID: "ws-c", CreatedByID: "user-c", Title: "Hop 1",
		SourceContent: "Hop 1", Status: models.PublicationStatusDraft,
		CorrectsPublicationID: origPubID, MetadataJSON: "{}", ReleasePlanJSON: "{}",
	})

	var safeIDs, unsafeIDs []string
	var unsafeCases []targetCase
	for _, tc := range allCases {
		if tc.wantSafeToResend && len(safeIDs) < 3 {
			id := fmt.Sprintf("pub-safe-%d", len(safeIDs))
			safeIDs = append(safeIDs, id)
			corrPubs = append(corrPubs, models.Publication{
				ID: id, WorkspaceID: "ws-c", CreatedByID: "user-c", Title: id,
				SourceContent: id, Status: models.PublicationStatusDraft,
				CorrectsPublicationID: hop1ID, MetadataJSON: "{}", ReleasePlanJSON: "{}",
			})
			corrRenditions = append(corrRenditions, models.Rendition{
				ID: "r-" + id, PublicationID: id,
				SocialAccountID: tc.target.SocialAccountID, TargetKey: tc.target.TargetKey,
				Platform: "x", Status: models.RenditionStatusDraft, SettingsJSON: "{}",
			})
		}
		if !tc.wantSafeToResend && len(unsafeIDs) < 12 && (tc.renditionStatus == models.RenditionStatusPublished ||
			tc.renditionStatus == models.RenditionStatusPublishing ||
			tc.segPublished ||
			tc.deliveryState == providerwrite.DeliveryAmbiguous ||
			tc.deliveryState == providerwrite.DeliverySubmitted ||
			tc.deliveryState == providerwrite.DeliveryLive ||
			tc.deliveryState == providerwrite.DeliveryManualResolution) {
			id := fmt.Sprintf("pub-unsafe-%d", len(unsafeIDs))
			unsafeIDs = append(unsafeIDs, id)
			unsafeCases = append(unsafeCases, tc)
			corrPubs = append(corrPubs, models.Publication{
				ID: id, WorkspaceID: "ws-c", CreatedByID: "user-c", Title: id,
				SourceContent: id, Status: models.PublicationStatusDraft,
				CorrectsPublicationID: hop1ID, MetadataJSON: "{}", ReleasePlanJSON: "{}",
			})
			corrRenditions = append(corrRenditions, models.Rendition{
				ID: "r-" + id, PublicationID: id,
				SocialAccountID: tc.target.SocialAccountID, TargetKey: tc.target.TargetKey,
				Platform: "x", Status: models.RenditionStatusDraft, SettingsJSON: "{}",
			})
		}
	}
	require.NotEmpty(t, safeIDs)
	require.NotEmpty(t, unsafeIDs)

	_, err = db.NewInsert().Model(&corrPubs).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&corrRenditions).Exec(ctx)
	require.NoError(t, err)

	for _, id := range safeIDs {
		require.NoError(t, lifecycle.RequireNotAlreadySent(ctx, db, id))
	}
	for i, id := range unsafeIDs {
		tc := unsafeCases[i]
		var alreadySent *lifecycle.AlreadySentError
		err = lifecycle.RequireNotAlreadySent(ctx, db, id)
		require.ErrorAs(t, err, &alreadySent, "unsafe target %+v (status=%s segPub=%t delivery=%q) must be rejected",
			tc.target, tc.renditionStatus, tc.segPublished, tc.deliveryState)
	}
}
