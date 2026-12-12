package api

import (
	"context"
	"net/http"
	"net/url"
)

type PostingSchedule struct {
	ID             string `json:"id"`
	WorkspaceID    string `json:"workspace_id"`
	UTCHour        int    `json:"utc_hour"`
	UTCMinute      int    `json:"utc_minute"`
	DayOfWeek      int    `json:"day_of_week"`
	LocalHour      int    `json:"local_hour"`
	LocalMinute    int    `json:"local_minute"`
	LocalDayOfWeek int    `json:"local_day_of_week"`
	Label          string `json:"label,omitempty"`
	IsActive       bool   `json:"is_active"`
	CreatedAt      string `json:"created_at"`
}

type NextAvailableSlotInput struct {
	WorkspaceID string
}

type NextAvailableSlotOutput struct {
	Slot     *PostingSchedule `json:"slot,omitempty"`
	SlotTime string           `json:"slot_time"`
	Message  string           `json:"message"`
}

type CreatePostingScheduleInput struct {
	WorkspaceID    string `json:"workspace_id"`
	UTCHour        int    `json:"utc_hour"`
	UTCMinute      int    `json:"utc_minute"`
	DayOfWeek      int    `json:"day_of_week"`
	LocalHour      *int   `json:"local_hour,omitempty"`
	LocalMinute    *int   `json:"local_minute,omitempty"`
	LocalDayOfWeek *int   `json:"local_day_of_week,omitempty"`
	Label          string `json:"label,omitempty"`
}

type UpdatePostingScheduleInput struct {
	UTCHour   *int    `json:"utc_hour,omitempty"`
	UTCMinute *int    `json:"utc_minute,omitempty"`
	DayOfWeek *int    `json:"day_of_week,omitempty"`
	Label     *string `json:"label,omitempty"`
	IsActive  *bool   `json:"is_active,omitempty"`
}

type SuggestPostingScheduleOutput struct {
	Schedules []PostingSchedule `json:"schedules"`
	Message   string            `json:"message"`
}

func (c *Client) ListPostingSchedules(ctx context.Context, workspaceID string) ([]PostingSchedule, error) {
	return getList[PostingSchedule](ctx, c, "/api/v1/posting-schedules", url.Values{"workspace_id": {workspaceID}})
}

func (c *Client) CreatePostingSchedule(ctx context.Context, in CreatePostingScheduleInput) (*PostingSchedule, error) {
	return doJSON[PostingSchedule](ctx, c, http.MethodPost, "/api/v1/posting-schedules", in)
}

func (c *Client) UpdatePostingSchedule(ctx context.Context, scheduleID string, in UpdatePostingScheduleInput) (*PostingSchedule, error) {
	return doJSON[PostingSchedule](ctx, c, http.MethodPatch, "/api/v1/posting-schedules/"+url.PathEscape(scheduleID), in)
}

func (c *Client) DeletePostingSchedule(ctx context.Context, scheduleID string) error {
	return c.DeleteJSON(ctx, "/api/v1/posting-schedules/"+url.PathEscape(scheduleID), nil)
}

func (c *Client) SuggestPostingSchedule(ctx context.Context, workspaceID string, postsPerDay int) (*SuggestPostingScheduleOutput, error) {
	return doJSON[SuggestPostingScheduleOutput](ctx, c, http.MethodPost, "/api/v1/posting-schedules/suggest", map[string]any{
		"workspace_id":  workspaceID,
		"posts_per_day": postsPerDay,
	})
}

func (c *Client) NextAvailableSlot(ctx context.Context, in NextAvailableSlotInput) (*NextAvailableSlotOutput, error) {
	return doJSON[NextAvailableSlotOutput](ctx, c, http.MethodGet, "/api/v1/posting-schedules/next-slot?workspace_id="+url.QueryEscape(in.WorkspaceID), nil)
}
