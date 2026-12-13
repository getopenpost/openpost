package models

import (
	"time"

	"github.com/uptrace/bun"
)

const (
	TrackedLinkActive   = "active"
	TrackedLinkPaused   = "paused"
	TrackedLinkArchived = "archived"

	TrackedLinkStandalone = "standalone"
	TrackedLinkFromPost   = "post"

	LinkDomainActive   = "active"
	LinkDomainPending  = "pending"
	LinkDomainDisabled = "disabled"
)

// TrackedLinkTarget is one weighted destination of a split link.
type TrackedLinkTarget struct {
	URL    string `json:"url" doc:"Public HTTP or HTTPS destination"`
	Weight int    `json:"weight" doc:"Relative share of clicks, 1 to 100"`
}

type TrackedLink struct {
	bun.BaseModel   `bun:"table:tracked_links,alias:link"`
	ID              string              `bun:"id,pk"`
	WorkspaceID     string              `bun:"workspace_id"`
	Domain          string              `bun:"domain"`
	Slug            string              `bun:"slug"`
	Destination     string              `bun:"destination"`
	Title           string              `bun:"title"`
	Campaign        string              `bun:"campaign"`
	Tags            []string            `bun:"tags,type:jsonb"`
	Status          string              `bun:"status"`
	ExpiresAt       *time.Time          `bun:"expires_at"`
	NextDestination string              `bun:"next_destination"`
	SwitchAt        *time.Time          `bun:"switch_at"`
	Targets         []TrackedLinkTarget `bun:"targets,type:jsonb"`
	Revision        int                 `bun:"revision"`
	// Origin records where the link was created and never changes.
	Origin string `bun:"origin"`
	// Locked freezes routing while a reviewed or delivered post uses the link.
	Locked    bool      `bun:"locked"`
	CreatedBy string    `bun:"created_by"`
	CreatedAt time.Time `bun:"created_at"`
	UpdatedAt time.Time `bun:"updated_at"`
	// Clicks is the stored 30-day total, selected from tracked_link_totals.
	Clicks int64 `bun:"clicks,scanonly"`
}

type TrackedLinkDomain struct {
	bun.BaseModel `bun:"table:tracked_link_domains,alias:link_domain"`
	ID            string     `bun:"id,pk"`
	WorkspaceID   string     `bun:"workspace_id"`
	Hostname      string     `bun:"hostname"`
	Status        string     `bun:"status"`
	Challenge     string     `bun:"challenge"`
	IsDefault     bool       `bun:"is_default"`
	CreatedBy     string     `bun:"created_by"`
	CreatedAt     time.Time  `bun:"created_at"`
	UpdatedAt     time.Time  `bun:"updated_at"`
	VerifiedAt    *time.Time `bun:"verified_at"`
}

// TrackedLinkAddress reserves one hostname and path forever.
type TrackedLinkAddress struct {
	bun.BaseModel `bun:"table:tracked_link_addresses,alias:link_address"`
	Domain        string `bun:"domain,pk"`
	Slug          string `bun:"slug,pk"`
}

type TrackedLinkRequest struct {
	bun.BaseModel `bun:"table:tracked_link_requests,alias:link_request"`
	WorkspaceID   string    `bun:"workspace_id,pk"`
	RequestID     string    `bun:"request_id,pk"`
	PayloadHash   string    `bun:"payload_hash"`
	LinkIDs       []string  `bun:"link_ids,type:jsonb"`
	CreatedAt     time.Time `bun:"created_at"`
}
