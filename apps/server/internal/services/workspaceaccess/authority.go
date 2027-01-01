package workspaceaccess

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/textutil"
)

// CredentialSnapshot binds a ticket or relay to the login that must still
// be active when it is presented to Restore.
func (actor ActorFacts) CredentialSnapshot(workspaceID string, decision Decision, now time.Time) StoredAuthority {
	actor = actor.Normalized()
	return StoredAuthority{UserID: actor.UserID, WorkspaceID: workspaceID, OrganizationID: decision.OrganizationID, IdentityProviderID: decision.ProviderID, AssuredAt: now, Credential: &actor}
}

// WorkSnapshot records accepted work for AuthorizeStored. A worker acts on
// the original request without borrowing the login that submitted it.
func (actor ActorFacts) WorkSnapshot(workspaceID string, decision Decision, now time.Time) StoredAuthority {
	authority := actor.CredentialSnapshot(workspaceID, decision, now)
	authority.Credential.SessionID, authority.Credential.TokenID = "", ""
	if *authority.Credential == (ActorFacts{UserID: authority.UserID}) {
		authority.Credential = nil
	}
	return authority
}

// IsBrowserSession rejects credentials that the browser-only link columns
// cannot represent. A new credential field must be considered here too.
func (actor ActorFacts) IsBrowserSession() bool {
	return actor.SessionID != "" && actor == (ActorFacts{UserID: actor.UserID, SessionID: actor.SessionID, Origin: actor.Origin})
}

// BrowserAuthority reads the two columns of a browser-only connection link.
// Issuance excludes tokens, installation grants and workspace-bound credentials.
func BrowserAuthority(userID, sessionID, workspaceID string) StoredAuthority {
	return StoredAuthority{UserID: userID, WorkspaceID: workspaceID, Credential: &ActorFacts{UserID: userID, SessionID: sessionID}}
}

// Restore is for credentials that authorize a later action. Never fall back to
// membership alone when the evidence is absent or the credential has changed.
func (a Authorizer) Restore(ctx context.Context, authority StoredAuthority, level Level) (ActorFacts, Decision, error) {
	denied := Decision{Level: level, Reason: "stored workspace credential is unavailable"}
	if authority.Credential == nil || authority.UserID == "" || authority.Credential.UserID != authority.UserID || !knownLevel(level) {
		return ActorFacts{}, denied, nil
	}
	actor := *authority.Credential
	active, err := a.credentialActive(ctx, actor)
	if err != nil || !active {
		return ActorFacts{}, denied, err
	}
	decision, err := a.Authorize(ctx, authority.WorkspaceID, actor, level)
	if err != nil || !decision.Allowed {
		return ActorFacts{}, decision, err
	}
	if authority.OrganizationID != "" && decision.OrganizationID != authority.OrganizationID {
		return ActorFacts{}, denied, nil
	}
	return actor, decision, nil
}

func (a Authorizer) credentialActive(ctx context.Context, actor ActorFacts) (bool, error) {
	if actor.SessionID != "" {
		// The MCP transport may narrow a session to a workspace or scope.
		// An installation always authenticates with its own API token.
		if actor.TokenID != "" || actor.ExternalInstallationID != "" || actor.DelegatedScopes != "" {
			return false, nil
		}
		return a.db.NewSelect().Model((*models.UserSession)(nil)).
			Where("id = ? AND user_id = ?", actor.SessionID, actor.UserID).
			Where("revoked_at IS NULL AND expires_at > clock_timestamp()").Exists(ctx)
	}
	return a.tokenActive(ctx, actor)
}

func (a Authorizer) tokenActive(ctx context.Context, actor ActorFacts) (bool, error) {
	if scope, err := apitokens.NormalizeScope(actor.Scope); actor.TokenID == "" || err != nil || scope != actor.Scope {
		return false, nil
	}
	var token models.APIToken
	err := a.db.NewSelect().Model(&token).Column("id", "client_id", "scope", "audience", "workspace_id", "installation_id").
		Where("id = ? AND user_id = ? AND revoked_at IS NULL", actor.TokenID, actor.UserID).
		Where("expires_at IS NULL OR expires_at > clock_timestamp()").Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if token.Scope != actor.Scope || token.Audience != actor.Audience || token.WorkspaceID != actor.CredentialWorkspaceID ||
		token.InstallationID != actor.ExternalInstallationID || textutil.FirstNonEmpty(token.ClientID, token.ID) != actor.ClientID {
		return false, nil
	}
	if token.InstallationID == "" {
		return actor.DelegatedScopes == "" && actor.Scope != apitokens.ScopeExternalApp, nil
	}
	return a.currentScopes(ctx, actor)
}

func (a Authorizer) currentScopes(ctx context.Context, actor ActorFacts) (bool, error) {
	scopes, err := apitokens.InstallationScopes(ctx, a.db, actor.ExternalInstallationID, actor.UserID, actor.ClientID, actor.Scope)
	if errors.Is(err, apitokens.ErrRevokedToken) {
		return false, nil
	}
	return err == nil && actor.DelegatedScopes == scopes, err
}

// WorkActor propagates an authorized request's workspace and app restrictions
// to nested commands. It never authenticates the worker as a live login.
func (authority StoredAuthority) WorkActor() ActorFacts {
	if authority.Credential == nil {
		return LegacyActor(authority.UserID)
	}
	actor := *authority.Credential
	actor.SessionID, actor.TokenID = "", ""
	return actor
}

// AuthorizeStored checks work already accepted for execution. Sign-out and
// token rotation do not cancel it. The current policy, role, plan and any
// installation and grants must still permit the operation.
func (a Authorizer) AuthorizeStored(ctx context.Context, authority StoredAuthority, level Level) (Decision, error) {
	actor := authority.WorkActor()
	denied := Decision{Level: level, Reason: "stored workspace authority is unavailable"}
	if actor.UserID != authority.UserID || !knownLevel(level) {
		return denied, nil
	}
	if actor.ExternalInstallationID != "" {
		allowed, err := a.currentScopes(ctx, actor)
		if err != nil || !allowed {
			return denied, err
		}
	} else if actor.DelegatedScopes != "" || actor.Scope == apitokens.ScopeExternalApp {
		return denied, nil
	}
	return a.authorize(ctx, authority.WorkspaceID, actor, level, &authority)
}

// RecordAuthor is for records that belong to a person independently of a
// login, such as a review link or reminder. New jobs use WorkSnapshot.
func RecordAuthor(userID, workspaceID string) StoredAuthority {
	return StoredAuthority{UserID: userID, WorkspaceID: workspaceID}
}

// LegacyActor identifies the author of an older record without asserting a session.
func LegacyActor(userID string) ActorFacts { return ActorFacts{UserID: userID} }
