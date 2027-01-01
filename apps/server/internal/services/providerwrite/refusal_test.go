package providerwrite

import (
	"context"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

// sendOnce runs one send and returns the error the fence reports for it.
func sendOnce(t *testing.T, service *Service, input Input, checkpoint *platform.PublishResult, result platform.PublishResult, sendErr error) error {
	t.Helper()
	_, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		if checkpoint != nil {
			require.NoError(t, control.Checkpoint(*checkpoint))
		}
		return result, sendErr
	}, nil)
	return err
}

func pendingReceipt() platform.PublishResult {
	return platform.PublishResult{
		SubmissionState: platform.PublishSubmissionPending, ProviderState: "processing",
		ProviderReference: "receipt-1", RetrySafety: platform.PublishRetryReconcileOnly,
	}
}

func TestSendOutcomeNeedsProofToFailDefinitely(t *testing.T) {
	refused := &platform.HTTPError{StatusCode: http.StatusBadRequest, Code: "invalid"}
	claim := platform.PublishResult{SubmissionState: platform.PublishSubmissionRejected, RetrySafety: platform.PublishRetrySafe}
	receipt := pendingReceipt()
	partial := platform.RefusedResult(platform.PublishResult{})
	partial.RetrySafety = platform.PublishRetryNever
	for _, tc := range []struct {
		name       string
		checkpoint *platform.PublishResult
		result     platform.PublishResult
		err        error
		status     string
		submission platform.PublishSubmissionState
		retry      platform.PublishRetrySafety
	}{
		{"refusing answer", nil, platform.PublishResult{}, refused, StatusDefiniteFailure, platform.PublishSubmissionRejected, platform.PublishRetrySafe},
		{"rate limit", nil, platform.PublishResult{}, &platform.HTTPError{StatusCode: http.StatusTooManyRequests}, StatusDefiniteFailure, platform.PublishSubmissionRejected, platform.PublishRetrySafe},
		{"not sent", nil, platform.NotSentResult(platform.PublishResult{}), errors.New("missing media"), StatusDefiniteFailure, platform.PublishSubmissionNotSent, platform.PublishRetrySafe},
		{"not sent after a checkpoint", &receipt, platform.NotSentResult(receipt), errors.New("missing media"), StatusDefiniteFailure, platform.PublishSubmissionNotSent, platform.PublishRetrySafe},
		{"refused after a checkpoint", &receipt, platform.RefusedResult(receipt), refused, StatusDefiniteFailure, platform.PublishSubmissionRejected, platform.PublishRetrySafe},
		{"refused part of a live operation", nil, partial, refused, StatusDefiniteFailure, platform.PublishSubmissionRejected, platform.PublishRetryNever},
		{"reported failure", &receipt, platform.ReportedFailureResult(receipt), nil, StatusDefiniteFailure, platform.PublishSubmissionRejected, platform.PublishRetryNever},

		{"claim without proof", nil, claim, errors.New("something failed"), StatusAmbiguous, platform.PublishSubmissionUnknown, platform.PublishRetryNever},
		{"claim with a server error", nil, claim, &platform.HTTPError{StatusCode: http.StatusBadGateway}, StatusAmbiguous, platform.PublishSubmissionUnknown, platform.PublishRetryNever},
		{"claim without proof but with a receipt", &receipt, claim, errors.New("something failed"), StatusSending, platform.PublishSubmissionPending, platform.PublishRetryReconcileOnly},
		{"error after a receipt", &receipt, platform.PublishResult{}, refused, StatusSending, platform.PublishSubmissionPending, platform.PublishRetryReconcileOnly},
		{"unknown after a receipt", &receipt, platform.PublishResult{SubmissionState: platform.PublishSubmissionUnknown}, refused, StatusSending, platform.PublishSubmissionPending, platform.PublishRetryReconcileOnly},
		{"failed later step", nil, platform.PublishResult{}, platform.NotAboutWrite(refused), StatusAmbiguous, platform.PublishSubmissionUnknown, platform.PublishRetryNever},
		{"conflict", nil, platform.PublishResult{}, &platform.HTTPError{StatusCode: http.StatusConflict}, StatusAmbiguous, platform.PublishSubmissionUnknown, platform.PublishRetryNever},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service := New(newProviderWriteTestDB(t))
			input := providerWriteTestInput(t, "proof")
			require.Error(t, sendOnce(t, service, input, tc.checkpoint, tc.result, tc.err))
			attempt := latestProviderWriteAttempt(t, service.db, input.OperationID)
			require.Equal(t, tc.status, attempt.Status)
			require.Equal(t, string(tc.submission), attempt.SubmissionState)
			require.Equal(t, string(tc.retry), attempt.RetrySafety)
		})
	}
}

func TestErrorBesideAnAcceptanceNeverFailsTheLivePost(t *testing.T) {
	service := New(newProviderWriteTestDB(t))
	input := providerWriteTestInput(t, "accepted-with-error")
	// The accepted checkpoint did not reach the database, so only the returned
	// result knows the post id.
	require.NoError(t, sendOnce(t, service, input, nil, platform.AcceptedPublishResult("live-1"), &platform.HTTPError{StatusCode: http.StatusForbidden}))
	attempt := latestProviderWriteAttempt(t, service.db, input.OperationID)
	require.Equal(t, StatusAccepted, attempt.Status)
	require.Equal(t, "live-1", attempt.ExternalID)
}

func TestKnownPostIDOnlyFailsOnTheProvidersReport(t *testing.T) {
	refused := &platform.HTTPError{StatusCode: http.StatusForbidden}
	receipt := pendingReceipt()
	receipt.ExternalID = "post-1"
	for _, tc := range []struct {
		result platform.PublishResult
		status string
	}{
		{platform.RefusedResult(receipt), StatusSending},
		{platform.NotSentResult(receipt), StatusSending},
		{platform.ReportedFailureResult(receipt), StatusDefiniteFailure},
	} {
		t.Run(string(tc.result.RefusalProof()), func(t *testing.T) {
			service := New(newProviderWriteTestDB(t))
			input := providerWriteTestInput(t, "known-id")
			require.Error(t, sendOnce(t, service, input, &receipt, tc.result, refused))
			attempt := latestProviderWriteAttempt(t, service.db, input.OperationID)
			require.Equal(t, tc.status, attempt.Status)
			require.Equal(t, "post-1", attempt.ExternalID)
		})
	}
}

func TestLookingUpASubmittedWrite(t *testing.T) {
	denied := &platform.HTTPError{StatusCode: http.StatusForbidden}
	claim := platform.PublishResult{SubmissionState: platform.PublishSubmissionRejected, RetrySafety: platform.PublishRetryNever}
	unreadable, unreadableErr := platform.UnreadableCheckpointResult(errors.New("unknown version"))
	for _, tc := range []struct {
		name      string
		result    platform.PublishResult
		err       error
		reconcile string
		resume    string
		retry     platform.PublishRetrySafety
	}{
		{"denied lookup", platform.PublishResult{}, denied, StatusSending, StatusSending, platform.PublishRetryReconcileOnly},
		{"denied lookup claimed as a refusal", claim, denied, StatusSending, StatusSending, platform.PublishRetryReconcileOnly},
		// Only a resume sends, so only a resume can be refused.
		{"refused", platform.RefusedResult(platform.PublishResult{}), denied, StatusSending, StatusDefiniteFailure, platform.PublishRetryNever},
		{"reported", platform.ReportedFailureResult(platform.PublishResult{}), nil, StatusDefiniteFailure, StatusDefiniteFailure, platform.PublishRetryNever},
		{"unreadable checkpoint", unreadable, unreadableErr, StatusAmbiguous, StatusAmbiguous, platform.PublishRetryNever},
	} {
		for _, mode := range []string{"reconcile", "resume"} {
			for _, interrupted := range []bool{false, true} {
				name := tc.name + " " + mode
				if interrupted {
					name += " after an interrupted worker"
				}
				t.Run(name, func(t *testing.T) {
					service := New(newProviderWriteTestDB(t))
					input := providerWriteTestInput(t, "lookup")
					receipt := pendingReceipt()
					require.Error(t, sendOnce(t, service, input, &receipt, receipt, nil))
					if interrupted {
						_, err := service.db.NewRaw("UPDATE provider_write_attempts SET status = ?", StatusAmbiguous).Exec(t.Context())
						require.NoError(t, err)
					}
					send := func(context.Context, *Control) (platform.PublishResult, error) {
						t.Fatal("a submitted write must not be sent again")
						return platform.PublishResult{}, nil
					}
					want, looks := tc.reconcile, 0
					var reconcile ReconcileFunc
					var resume ResumeFunc
					if mode == "resume" {
						want = tc.resume
						resume = func(context.Context, *Control, string) (platform.PublishResult, error) {
							looks++
							return tc.result, tc.err
						}
					} else {
						reconcile = func(context.Context, string) (platform.PublishResult, error) {
							looks++
							return tc.result, tc.err
						}
					}
					_, err := service.Execute(t.Context(), input, send, reconcile, resume)
					require.Error(t, err)
					require.Equal(t, 1, looks)
					attempt := latestProviderWriteAttempt(t, service.db, input.OperationID)
					require.Equal(t, want, attempt.Status)
					if want == StatusSending {
						require.Equal(t, string(platform.PublishRetryReconcileOnly), attempt.RetrySafety)
						return
					}
					require.Equal(t, string(tc.retry), attempt.RetrySafety)
					if want == StatusAmbiguous {
						require.Equal(t, DeliveryManualResolution, deliveryState(attempt))
						_, err = service.Execute(t.Context(), input, send, reconcile, resume)
						require.True(t, IsAmbiguous(err))
						require.Equal(t, 1, looks, "an unusable checkpoint is not read again")
					}
				})
			}
		}
	}
}

func TestAmbiguousSendInsideItsIdempotencyWindowStillRetries(t *testing.T) {
	service := New(newProviderWriteTestDB(t))
	input := providerWriteTestInput(t, "idempotent")
	sends := 0
	send := func(_ context.Context, control *Control) (platform.PublishResult, error) {
		sends++
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryIdempotent, IdempotencyTTL: time.Hour}))
		if sends == 1 {
			return platform.PublishResult{}, context.DeadlineExceeded
		}
		return platform.AcceptedPublishResult("post-1"), nil
	}
	_, err := service.Execute(t.Context(), input, send, nil)
	_, retryable := IsRetryable(err)
	require.True(t, retryable)
	result, err := service.Execute(t.Context(), input, send, nil)
	require.NoError(t, err)
	require.Equal(t, "post-1", result.ExternalID)
}

func TestOnlyProofMarksAWriteRefused(t *testing.T) {
	const root = "../.."
	checked := 0
	require.NoError(t, filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)
		if relative == "platform/refusal.go" {
			return nil
		}
		files := token.NewFileSet()
		file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		checked++
		for _, position := range refusedAssignments(file) {
			t.Errorf("internal/%s:%d marks a write refused without proof; use the constructors in platform/refusal.go", relative, files.Position(position).Line)
		}
		return nil
	}))
	require.Greater(t, checked, 500, "the whole server source is checked")
}

// refusedAssignments returns every use of PublishSubmissionRejected except
// its declaration, comparisons and switch cases, which only read a state.
func refusedAssignments(file *ast.File) []token.Pos {
	reads := map[ast.Expr]bool{}
	var used []token.Pos
	ast.Inspect(file, func(node ast.Node) bool {
		switch node := node.(type) {
		case *ast.BinaryExpr:
			if node.Op == token.EQL || node.Op == token.NEQ {
				reads[node.X], reads[node.Y] = true, true
			}
		case *ast.CaseClause:
			for _, value := range node.List {
				reads[value] = true
			}
		case *ast.ValueSpec:
			for _, name := range node.Names {
				reads[name] = true
			}
		case *ast.SelectorExpr:
			if node.Sel.Name == "PublishSubmissionRejected" && !reads[node] {
				used = append(used, node.Pos())
			}
			return false
		case *ast.Ident:
			if node.Name == "PublishSubmissionRejected" && !reads[node] {
				used = append(used, node.Pos())
			}
		}
		return true
	})
	return used
}

func TestRefusalGuardSeparatesAssignmentsFromReads(t *testing.T) {
	parse := func(body string) int {
		file, err := parser.ParseFile(token.NewFileSet(), "x.go", "package p\n"+body, parser.SkipObjectResolution)
		require.NoError(t, err)
		return len(refusedAssignments(file))
	}
	require.Zero(t, parse(`func f() { if r.State == platform.PublishSubmissionRejected {}; switch s { case PublishSubmissionRejected: } }`))
	require.Equal(t, 1, parse(`func f() { r.State = platform.PublishSubmissionRejected }`))
	require.Equal(t, 1, parse(`func f() { a, r.State = 1, PublishSubmissionRejected }`))
	require.Equal(t, 1, parse(`var r = R{State: platform.PublishSubmissionRejected}`))
	require.Equal(t, 1, parse(`func f() S { return PublishSubmissionRejected }`))
}
