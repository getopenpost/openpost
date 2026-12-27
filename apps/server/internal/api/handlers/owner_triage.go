package handlers

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/services/ownerissues"
	"github.com/uptrace/bun"
)

type OwnerPostHogInput struct {
	Body struct {
		ID          string    `json:"id,omitempty" maxLength:"100" pattern:"^[a-zA-Z0-9_-]+$"`
		Fingerprint string    `json:"fingerprint,omitempty" maxLength:"512"`
		Signal      string    `json:"signal,omitempty" enum:"created,reopened,spiking"`
		Title       string    `json:"title" minLength:"1" maxLength:"240"`
		Project     int       `json:"project" minimum:"1"`
		Region      string    `json:"region" enum:"us,eu"`
		Occurrences int       `json:"occurrences,omitempty" minimum:"0"`
		Impact      int       `json:"impact,omitempty" minimum:"0"`
		Version     string    `json:"version,omitempty" maxLength:"80"`
		Seen        time.Time `json:"seen"`
	}
}

func RegisterOwnerPostHog(api huma.API, db *bun.DB, edition, secret string) {
	op := huma.Operation{OperationID: "ingest-owner-posthog", Method: http.MethodPost, Path: "/integrations/posthog/issue", Tags: []string{"Admin"}, Summary: "Receive a minimal PostHog issue snapshot", MaxBodyBytes: 8192}
	op.Middlewares = huma.Middlewares{func(c huma.Context, next func(huma.Context)) {
		if edition != "cloud" || len(secret) < 32 || subtle.ConstantTimeCompare([]byte(c.Header("Authorization")), []byte("Bearer "+secret)) != 1 {
			_ = huma.WriteErr(api, c, 403, "invalid integration")
			return
		}
		next(c)
	}}
	huma.Register(api, op, func(ctx context.Context, in *OwnerPostHogInput) (*struct{}, error) {
		b := in.Body
		if b.Seen.After(time.Now().Add(5*time.Minute)) || b.Seen.IsZero() {
			return nil, huma.Error400BadRequest("invalid issue timestamp")
		}
		resurfaced := b.Signal == "reopened" || b.Signal == "spiking"
		priority := postHogPriority(b.Impact, resurfaced)
		link := fmt.Sprintf("https://%s.posthog.com/project/%d/error_tracking/%s", b.Region, b.Project, b.ID)
		key := link
		if b.ID == "" {
			fingerprint := strings.TrimSpace(b.Fingerprint)
			if fingerprint == "" || fingerprint == "." || fingerprint == ".." {
				return nil, huma.Error400BadRequest("missing issue identity")
			}
			link += "fingerprint/" + url.PathEscape(fingerprint)
			key = fmt.Sprintf("fingerprint:%x", sha256.Sum256([]byte(link)))
		}
		_, err := ownerissues.Upsert(ctx, db, ownerissues.Input{
			Source: "posthog", DedupeKey: key, ExternalURL: link, Title: b.Title,
			Category: b.Signal, Resurfaced: resurfaced, Occurrences: b.Occurrences, Impact: b.Impact,
			Priority: priority, Version: b.Version, LastSeen: b.Seen,
		})
		if errors.Is(err, ownerissues.ErrInvalid) {
			return nil, huma.Error400BadRequest("invalid snapshot")
		}
		if err != nil {
			return nil, huma.Error500InternalServerError("could not save snapshot")
		}
		return nil, nil
	})
}

func postHogPriority(impact int, resurfaced bool) string {
	priority := "normal"
	if impact >= 10 {
		priority = "urgent"
	} else if impact >= 3 || resurfaced {
		priority = "high"
	}
	return priority
}
