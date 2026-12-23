package publishingconnections

import (
	"context"

	"github.com/openpost/backend/internal/services/workspaceaccess"
)

// Attempt says which Workspace and network an unfinished sign-in is for, so a
// failure can be counted under its network. Both are empty once it is over.
func (s Service) Attempt(ctx context.Context, actor workspaceaccess.ActorFacts, state string) (workspaceID, network string) {
	login, err := s.pending(ctx, actor, state)
	if err != nil {
		return "", ""
	}
	return login.Workspace, login.Network
}
