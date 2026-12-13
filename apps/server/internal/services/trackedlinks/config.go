package trackedlinks

import (
	"context"

	"github.com/openpost/backend/internal/services/entitlements"
)

// Config defines the operator-controlled short host and branded CNAME target.
// An empty value disables the corresponding type of issuance.
type Config struct {
	Plans              entitlements.Service
	StopSharedIssuance bool
	SharedHost         string
	CNAME              string
	Hosted             bool
}

// Existing redirects and read access are independent of subscription health.
func (s *Service) canIssue(ctx context.Context, workspaceID, userID string) error {
	if !s.cfg.Hosted || s.cfg.Plans == nil {
		return nil
	}
	d, err := s.cfg.Plans.Check(ctx, entitlements.Request{WorkspaceID: workspaceID, UserID: userID, Amount: 1, Limit: entitlements.LimitTrackedLinksMonthly})
	if err != nil {
		return err
	}
	if !d.Allowed {
		return requestError{ErrQuota, "An active subscription is required to create links or connect a domain"}
	}
	return nil
}
