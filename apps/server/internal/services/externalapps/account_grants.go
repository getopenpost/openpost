package externalapps

import (
	"context"
	"errors"

	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/schema"
)

// An application installation is given single accounts of a workspace. The
// functions here are the only place that says what follows from that. They take
// the actor of the request or of the stored work:
//
//   - SeesAccount and SeesPost are conditions for the query that reads, so lists,
//     totals, counts and searches leave out what was not given.
//   - RequireAccounts and RequirePost refuse a change, inside the transaction
//     that makes it.
//
// SeesEvent answers for a webhook, which belongs to the installation itself.
//
// A person, a browser session and a manual API token hold no installation, so
// every condition is true for them and nothing is refused.

// ErrAccountNotGranted means the installation was not granted every social
// account a request touches.
var ErrAccountNotGranted = errors.New("external application is not granted every social account")

// grantedAccounts selects the accounts an installation holds now. Grants are
// the account snapshot approved at consent; a missing or revoked workspace
// grant gives none.
const grantedAccounts = `SELECT granted.social_account_id FROM external_app_account_grants AS granted
	JOIN external_app_workspace_grants AS opened ON opened.installation_id = granted.installation_id
		AND opened.workspace_id = granted.workspace_id AND opened.revoked_at IS NULL
	JOIN social_accounts AS held ON held.id = granted.social_account_id AND held.workspace_id = granted.workspace_id
	WHERE granted.installation_id = ?`

// SeesAccount is the condition that the actor may use the account whose ID is
// in column, an SQL expression written in code. Use it as Where("?", ...) or as
// an argument of a raw query.
func SeesAccount(actor workspaceaccess.ActorFacts, column string) schema.QueryWithArgs {
	if actor.ExternalInstallationID == "" {
		return bun.SafeQuery("TRUE")
	}
	return holdsAccount(actor.ExternalInstallationID, column)
}

func holdsAccount(installationID, column string) schema.QueryWithArgs {
	return bun.SafeQuery(column+" IN ("+grantedAccounts+")", installationID)
}

// SeesPost is the condition that the actor may know about the post whose ID is
// in column: the post has no destination yet, or at least one of them is an
// account the actor was given.
func SeesPost(actor workspaceaccess.ActorFacts, column string) schema.QueryWithArgs {
	if actor.ExternalInstallationID == "" {
		return bun.SafeQuery("TRUE")
	}
	return holdsPost(actor.ExternalInstallationID, column)
}

func holdsPost(installationID, column string) schema.QueryWithArgs {
	return bun.SafeQuery(`(NOT EXISTS (SELECT 1 FROM renditions AS destination WHERE destination.publication_id = `+column+`)
		OR EXISTS (SELECT 1 FROM renditions AS destination WHERE destination.publication_id = `+column+` AND ?))`,
		holdsAccount(installationID, "destination.social_account_id"))
}

// SeesEvent reports whether an installation may receive an event about a post
// now. It follows the rule for reading posts, and an event about one
// destination needs that destination's account. Once the post or the
// destination is gone, nothing says whose it was, so the answer is no.
func SeesEvent(ctx context.Context, db bun.IDB, installationID, publicationID, renditionID string) (bool, error) {
	var visible bool
	err := db.NewRaw(`SELECT EXISTS (SELECT 1 FROM publications AS post WHERE post.id = ? AND ?)
		AND (? = '' OR EXISTS (SELECT 1 FROM renditions AS sent WHERE sent.id = ? AND sent.publication_id = ? AND ?))`,
		publicationID, holdsPost(installationID, "post.id"),
		renditionID, renditionID, publicationID, holdsAccount(installationID, "sent.social_account_id")).Scan(ctx, &visible)
	return visible, err
}

// SeesJob is the condition that the actor may know about a background job,
// where job is the alias of the jobs table. An application sees the work of its
// own accounts: the job names one of them, or a post that goes nowhere else.
// Work that names neither is left out, because its errors may speak of any
// account.
func SeesJob(actor workspaceaccess.ActorFacts, job string) schema.QueryWithArgs {
	if actor.ExternalInstallationID == "" {
		return bun.SafeQuery("TRUE")
	}
	account := "COALESCE(" + job + ".payload ->> 'account_id', " + job + ".payload ->> 'social_account_id')"
	rendition := job + ".payload ->> 'rendition_id'"
	post := "COALESCE(" + job + ".payload ->> 'publication_id', CASE WHEN " + job + ".type = 'publish_publication' THEN NULLIF(" + job + ".scope_id, '') END)"
	// Collection jobs carry only the ID of the account or destination they read.
	subject := job + ".payload ->> 'id'"
	return bun.SafeQuery(`(CASE
		WHEN `+rendition+` <> '' THEN EXISTS (SELECT 1 FROM renditions AS named WHERE named.id = `+rendition+` AND ?)
		WHEN `+account+` <> '' THEN ?
		WHEN `+post+` <> '' THEN EXISTS (SELECT 1 FROM publications AS named WHERE named.id = `+post+`)
			AND NOT EXISTS (SELECT 1 FROM renditions AS named WHERE named.publication_id = `+post+` AND NOT ?)
		WHEN `+subject+` <> '' THEN ? OR EXISTS (SELECT 1 FROM renditions AS named WHERE named.id = `+subject+` AND ?)
		ELSE FALSE END)`,
		SeesAccount(actor, "named.social_account_id"), SeesAccount(actor, account), SeesAccount(actor, "named.social_account_id"),
		SeesAccount(actor, subject), SeesAccount(actor, "named.social_account_id"))
}

// RequireAccounts returns ErrAccountNotGranted unless the actor may use every
// listed account in the workspace.
func RequireAccounts(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string, accountIDs []string) error {
	if actor.ExternalInstallationID == "" || len(accountIDs) == 0 {
		return nil
	}
	var missing bool
	if err := db.NewRaw(`SELECT EXISTS (SELECT 1 FROM unnest(ARRAY[?]::text[]) AS wanted(id)
		WHERE NOT EXISTS (SELECT 1 FROM social_accounts AS account WHERE account.id = wanted.id AND account.workspace_id = ? AND ?))`,
		bun.List(accountIDs), workspaceID, SeesAccount(actor, "account.id")).Scan(ctx, &missing); err != nil {
		return err
	}
	if missing {
		return ErrAccountNotGranted
	}
	return nil
}

// RequirePost returns ErrAccountNotGranted unless the actor may use every
// stored destination of the post, including ones a request omits or removes.
// Call it in the transaction that changes the post, after locking it, and
// before replaying an earlier answer.
func RequirePost(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, publicationID string) error {
	if actor.ExternalInstallationID == "" {
		return nil
	}
	var withheld bool
	if err := db.NewRaw("SELECT EXISTS (SELECT 1 FROM renditions AS stored WHERE stored.publication_id = ? AND NOT ?)",
		publicationID, SeesAccount(actor, "stored.social_account_id")).Scan(ctx, &withheld); err != nil {
		return err
	}
	if withheld {
		return ErrAccountNotGranted
	}
	return nil
}

// AuthorizeAccountJob checks accepted work against the current workspace
// and account grants before contacting the provider.
func AuthorizeAccountJob(ctx context.Context, db bun.IDB, authority workspaceaccess.StoredAuthority, userID, workspaceID, accountID string, level workspaceaccess.Level) (bool, error) {
	if authority == (workspaceaccess.StoredAuthority{}) {
		// Jobs written before authority snapshots recorded only the submitting user.
		authority = workspaceaccess.RecordAuthor(userID, workspaceID)
	}
	if userID != authority.UserID || workspaceID != authority.WorkspaceID {
		return false, nil
	}
	decision, err := workspaceaccess.NewAuthorizer(db).AuthorizeStored(ctx, authority, level)
	if err != nil || !decision.Allowed {
		return decision.Allowed, err
	}
	err = RequireAccounts(ctx, db, authority.WorkActor(), workspaceID, []string{accountID})
	if errors.Is(err, ErrAccountNotGranted) {
		return false, nil
	}
	return err == nil, err
}
