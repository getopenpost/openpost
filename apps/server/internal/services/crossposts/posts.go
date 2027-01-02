package crossposts

import (
	"context"
	"errors"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// Posts is the owner of publications. Every write carries a key, so a repeat
// after a crash returns the first answer. Admission is the first step of the
// transaction that writes, and the record function its last; when one of them
// fails, nothing is written. A write that names a revision fails with ErrEdited
// when the post has another one.
type Posts interface {
	// Create writes all drafts of one original together.
	Create(ctx context.Context, authority workspaceaccess.StoredAuthority, key string, posts []CopyPost, admit Admission, record RecordPosts) ([]string, error)
	// Move takes accounts out of a draft into a new draft with the same content.
	Move(ctx context.Context, authority workspaceaccess.StoredAuthority, key, publicationID string, revision int, accountIDs []string, record RecordPosts) error
	Check(ctx context.Context, authority workspaceaccess.StoredAuthority, publicationID string) (PostCheck, error)
	// Publish sends a draft now. A post that is already under way stays as it is.
	Publish(ctx context.Context, authority workspaceaccess.StoredAuthority, key, publicationID string, revision int, admit Admission) error
	// ImportMedia stores one file and returns its media ID. The same key returns
	// the same file.
	ImportMedia(ctx context.Context, authority workspaceaccess.StoredAuthority, key string, media platform.AuthoredMedia) (string, error)
}

type Admission func(ctx context.Context, tx bun.Tx) error

type RecordPosts func(ctx context.Context, tx bun.Tx, publicationIDs []string) error

// CopyPost is the content of a copy, one part per post of a thread.
type CopyPost struct {
	Parts        []CopyPart
	Destinations []CopyDestination
}

type CopyPart struct {
	Body     string
	Mentions []posttext.MentionSpan
	Media    []CopyMedia
}

type CopyMedia struct{ ID, AltText string }

type CopyDestination struct {
	AccountID string
	Settings  map[string]any
}

// PostCheck is our own check before publishing.
type PostCheck struct {
	// Wait is set while a file is still being examined or an account could not
	// be asked.
	Wait bool
	// Refused gives the first problem of each account that cannot publish.
	Refused map[string]string
}

// ErrBusy means that too many files are downloaded at the moment.
var ErrBusy = errors.New("too many downloads at once")

// ErrEdited means that somebody changed the post after OpenPost wrote it.
var ErrEdited = errors.New("the post was edited")

// Refusal is an answer that will not change by asking again, in words for
// people.
type Refusal struct{ Message string }

func (e *Refusal) Error() string { return e.Message }
