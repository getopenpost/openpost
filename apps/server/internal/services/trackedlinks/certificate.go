package trackedlinks

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// certificatePermission gates the reverse proxy's on-demand TLS handshake.
// A pending claim needs its first certificate before the HTTPS probe can pass.
// Never fetch the probe here: that would recursively start another handshake.
func (s *Service) certificatePermission(c echo.Context) error {
	req := c.Request()
	if req.Method != http.MethodGet || req.Header.Get("X-Forwarded-For") != "" || req.Header.Get("Forwarded") != "" {
		return c.NoContent(http.StatusForbidden)
	}
	host, err := brandedHostname(c.QueryParam("domain"), s.cfg)
	if err != nil {
		return c.NoContent(http.StatusForbidden)
	}
	ctx, cancel := context.WithTimeout(req.Context(), 3*time.Second)
	defer cancel()
	if !s.permitsCertificate(ctx, host) {
		return c.NoContent(http.StatusForbidden)
	}
	return c.NoContent(http.StatusNoContent)
}

func (s *Service) permitsCertificate(ctx context.Context, host string) bool {
	claims := func() *bun.SelectQuery {
		return s.db.NewSelect().Model((*models.TrackedLinkDomain)(nil)).
			Where("hostname = ? AND status IN ('pending','active')", host)
	}
	exists, err := claims().Exists(ctx)
	if err != nil || !exists {
		return false
	}
	records, err := s.verifier.LookupTXT(ctx, challengeRecord+host+".")
	if err != nil || len(records) == 0 {
		return false
	}
	for i, record := range records {
		records[i] = strings.TrimSpace(record)
	}
	matches, err := claims().Where("challenge IN (?)", bun.List(records)).Exists(ctx)
	return err == nil && matches && s.pointsHere(ctx, host)
}
