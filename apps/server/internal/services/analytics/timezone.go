package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
)

// workspaceLocation is the zone that defines a Workspace's calendar days for
// analytics: trend and follower buckets, custom date ranges and the export's
// daily table. It is the Workspace settings timezone (an IANA name). An empty,
// unknown or non-portable value ("Local") falls back to UTC instead of failing
// the read, because the zone only shapes buckets.
func (s *Service) workspaceLocation(ctx context.Context, workspaceID string) (*time.Location, error) {
	var workspace models.Workspace
	err := s.db.NewSelect().Model(&workspace).Column("timezone").Where("id = ?", workspaceID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return time.UTC, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load analytics workspace timezone: %w", err)
	}
	return resolveWorkspaceLocation(workspace.Timezone), nil
}

func resolveWorkspaceLocation(name string) *time.Location {
	name = strings.TrimSpace(name)
	if name == "" || strings.EqualFold(name, "local") {
		return time.UTC
	}
	location, err := time.LoadLocation(name)
	if err != nil {
		return time.UTC
	}
	return location
}
