package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/trackedlinks"
)

const (
	mcpToolLinkList   = "list_tracked_links"
	mcpToolLinkCreate = "create_tracked_links"
	mcpToolLinkUpdate = "update_tracked_link"
	mcpToolLinkDomain = "manage_link_domain"
	mcpToolLinkQR     = "get_tracked_link_qr"
	mcpToolLinkReport = "get_link_report"
)

// SetTrackedLinks enables the link tools with the same issuance limits as the
// REST API. Without it they report that tracked links are unavailable.
func (h *MCPHandler) SetTrackedLinks(cfg trackedlinks.Config) {
	h.trackedLinks = &trackedLinkHandler{db: h.db, service: trackedlinks.NewService(h.db, cfg)}
}

func mcpTrackedLinkTools() []mcpOperationDefinition {
	text := func(description string) map[string]any {
		return map[string]any{"type": "string", "description": description}
	}
	tool := func(name, title, description string, properties map[string]any, required []string, mode mcpOperationMode) mcpOperationDefinition {
		properties["workspace_id"] = map[string]any{"type": "string"}
		return mcpOperationDescriptor(map[string]any{"name": name, "title": title, "description": description,
			"inputSchema": map[string]any{"type": "object", "properties": properties, "required": append([]string{"workspace_id"}, required...), "additionalProperties": false},
		}, mode, false, name == mcpToolLinkDomain)
	}
	update := mcpAuthoringSchema[trackedlinks.TrackedLinkUpdate]()
	updateProperties, _ := update["properties"].(map[string]any)
	delete(updateProperties, "$schema")
	updateProperties["link_id"] = text("ID from list_tracked_links.")

	return []mcpOperationDefinition{
		tool(mcpToolLinkList, "List tracked links", "Read saved tracked links with their 30-day clicks, link domains, the default domain and the monthly allowance. Continue by raising offset until it reaches total.", map[string]any{
			"q":      map[string]any{"type": "string", "maxLength": 200, "description": "Match title, campaign, tag, destination or short URL."},
			"limit":  map[string]any{"type": "integer", "minimum": 1, "maximum": 200},
			"offset": map[string]any{"type": "integer", "minimum": 0},
		}, nil, mcpOperationQuery),
		tool(mcpToolLinkCreate, "Create tracked links", "Create 1 to 100 tracked links, or none if any is invalid. Returns links in request order. Destinations are kept exactly as given, so add UTM parameters yourself. Creating a link never changes a post: put the returned short_url in the post text to use it. Repeat request_id with the same links to retry safely.", map[string]any{
			"request_id": map[string]any{"type": "string", "minLength": 1, "maxLength": 200, "description": "Stable ID for this exact batch. A retry returns the first result."},
			"links":      map[string]any{"type": "array", "minItems": 1, "maxItems": 100, "items": mcpAuthoringSchema[trackedlinks.TrackedLinkInput]()},
		}, []string{"request_id", "links"}, mcpOperationExecute),
		tool(mcpToolLinkUpdate, "Update a tracked link", "Replace every editable field of a link. Read the link first and send back the fields to keep, because an omitted field is cleared. Use status to pause, archive or resume. A locked link keeps its destinations. Its domain and slug never change. Returns the saved link.", updateProperties, []string{"link_id", "revision", "status", "destination"}, mcpOperationExecute),
		tool(mcpToolLinkDomain, "Manage a link domain", "Add, verify, choose as default or disable a branded link domain. Requires Workspace admin access. After add, create the returned challenge as a TXT record at _openpost.<hostname> and point a CNAME at the cname from list_tracked_links, then verify. Disabling stops every link on the domain at once and needs confirm=true.", map[string]any{
			"action":   map[string]any{"type": "string", "enum": []string{"add", "verify", "default", "disable"}},
			"hostname": map[string]any{"type": "string", "minLength": 1, "maxLength": 253},
			"confirm":  mcpConfirmSchema("Must be true to disable a domain."),
		}, []string{"action", "hostname"}, mcpOperationExecute),
		tool(mcpToolLinkQR, "Get a link QR code", "Return a QR code for a tracked link's short URL. PNG is returned as an image, SVG as markup.", map[string]any{
			"link_id": text("ID from list_tracked_links."),
			"format":  map[string]any{"type": "string", "enum": []string{"png", "svg"}},
		}, []string{"link_id"}, mcpOperationQuery),
		tool(mcpToolLinkReport, "Get link clicks", "Read stored clicks for the Workspace, one link or one post. Breakdowns cover at most 30 days; longer ranges return daily totals. A placement marked shared uses a link that also appears elsewhere, so do not credit its clicks to that post. partial means some clicks were not counted.", map[string]any{
			"link_id": text("Only this link. Do not combine with post_id."),
			"post_id": text("Only links used by this post. Do not combine with link_id."),
			"days":    map[string]any{"type": "integer", "enum": []int{7, 30, 90, 365}, "description": "Defaults to 30."},
		}, nil, mcpOperationQuery),
	}
}

func (h *MCPHandler) callTrackedLinkTool(ctx context.Context, userID, name string, args map[string]any) (any, *mcpError) {
	if err := h.ensureWorkspaceAccess(ctx, userID, workspaceIDFromMCPArguments(args)); err != nil {
		return nil, err
	}
	if h.trackedLinks == nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "Tracked links are unavailable"}
	}
	body, err := h.executeTrackedLinkTool(ctx, name, args)
	if err != nil {
		return nil, mcpErrorFromProblem(err)
	}
	if qr, ok := body.(mcpLinkQR); ok {
		return map[string]any{"content": []mcpContent{qr.content()}, "structuredContent": qr}, nil
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "could not encode the link result"}
	}
	return map[string]any{"content": []mcpContent{{Type: "text", Text: string(encoded)}}, "structuredContent": body}, nil
}

func (h *MCPHandler) executeTrackedLinkTool(ctx context.Context, name string, args map[string]any) (any, error) {
	switch name {
	case mcpToolLinkList:
		return h.listMCPTrackedLinks(ctx, args)
	case mcpToolLinkCreate:
		return h.createMCPTrackedLinks(ctx, args)
	case mcpToolLinkUpdate:
		return h.updateMCPTrackedLink(ctx, args)
	case mcpToolLinkDomain:
		return h.manageMCPLinkDomain(ctx, args)
	case mcpToolLinkQR:
		return h.getMCPTrackedLinkQR(ctx, args)
	default:
		return h.getMCPLinkReport(ctx, args)
	}
}

func mcpLinkArguments[T any](args map[string]any) (T, error) {
	var input T
	if err := decodeMCPArguments(args, &input); err != nil {
		return input, huma.Error400BadRequest("invalid link arguments")
	}
	return input, nil
}

func (h *MCPHandler) listMCPTrackedLinks(ctx context.Context, args map[string]any) (any, error) {
	input, err := mcpLinkArguments[struct {
		WorkspaceID string `json:"workspace_id"`
		Query       string `json:"q"`
		Limit       int    `json:"limit"`
		Offset      int    `json:"offset"`
	}](args)
	if err != nil {
		return nil, err
	}
	if input.Limit == 0 {
		input.Limit = 50
	}
	out, err := h.trackedLinks.list(ctx, &TrackedLinkListInput{WorkspaceID: input.WorkspaceID, Query: input.Query, Limit: input.Limit, Offset: input.Offset})
	if err != nil {
		return nil, err
	}
	return out.Body, nil
}

func (h *MCPHandler) createMCPTrackedLinks(ctx context.Context, args map[string]any) (any, error) {
	input, err := mcpLinkArguments[struct {
		WorkspaceID string                          `json:"workspace_id"`
		RequestID   string                          `json:"request_id"`
		Links       []trackedlinks.TrackedLinkInput `json:"links"`
	}](args)
	if err != nil {
		return nil, err
	}
	request := &TrackedLinkCreateInput{WorkspaceID: input.WorkspaceID}
	request.Body.RequestID, request.Body.Links = input.RequestID, input.Links
	out, err := h.trackedLinks.create(ctx, request)
	if err != nil {
		return nil, err
	}
	return out.Body, nil
}

func (h *MCPHandler) updateMCPTrackedLink(ctx context.Context, args map[string]any) (any, error) {
	input, err := mcpLinkArguments[struct {
		WorkspaceID string `json:"workspace_id"`
		LinkID      string `json:"link_id"`
		trackedlinks.TrackedLinkUpdate
	}](args)
	if err != nil {
		return nil, err
	}
	out, err := h.trackedLinks.update(ctx, &TrackedLinkUpdateInput{WorkspaceID: input.WorkspaceID, ID: input.LinkID, Body: input.TrackedLinkUpdate})
	if err != nil {
		return nil, err
	}
	return out.Body, nil
}

func (h *MCPHandler) manageMCPLinkDomain(ctx context.Context, args map[string]any) (any, error) {
	input, err := mcpLinkArguments[struct {
		WorkspaceID string `json:"workspace_id"`
		Action      string `json:"action"`
		Hostname    string `json:"hostname"`
		Confirm     bool   `json:"confirm"`
	}](args)
	if err != nil {
		return nil, err
	}
	if input.Action == "disable" && !input.Confirm {
		return nil, huma.Error400BadRequest("Disabling a domain stops every link on it at once. Repeat the call with confirm=true to proceed")
	}
	request := &LinkDomainManageInput{WorkspaceID: input.WorkspaceID}
	request.Body.Action, request.Body.Hostname = input.Action, input.Hostname
	out, err := h.trackedLinks.manageDomain(ctx, request)
	if err != nil {
		return nil, err
	}
	return out.Body, nil
}

type mcpLinkQR struct {
	Format  string `json:"format"`
	DataURL string `json:"data_url"`
}

func (q mcpLinkQR) content() mcpContent {
	header, data, _ := strings.Cut(q.DataURL, ",")
	if q.Format == "svg" {
		if markup, err := base64.StdEncoding.DecodeString(data); err == nil {
			return mcpContent{Type: "text", Text: string(markup)}
		}
	}
	mimeType, _, _ := strings.Cut(strings.TrimPrefix(header, "data:"), ";")
	return mcpContent{Type: "image", MimeType: mimeType, Data: data}
}

func (h *MCPHandler) getMCPTrackedLinkQR(ctx context.Context, args map[string]any) (any, error) {
	input, err := mcpLinkArguments[struct {
		WorkspaceID string `json:"workspace_id"`
		LinkID      string `json:"link_id"`
		Format      string `json:"format"`
	}](args)
	if err != nil {
		return nil, err
	}
	if input.Format == "" {
		input.Format = "png"
	}
	out, err := h.trackedLinks.qr(ctx, &TrackedLinkQRInput{WorkspaceID: input.WorkspaceID, ID: input.LinkID, Format: input.Format})
	if err != nil {
		return nil, err
	}
	return mcpLinkQR{Format: input.Format, DataURL: out.Body.DataURL}, nil
}

func (h *MCPHandler) getMCPLinkReport(ctx context.Context, args map[string]any) (any, error) {
	input, err := mcpLinkArguments[struct {
		WorkspaceID string `json:"workspace_id"`
		LinkID      string `json:"link_id"`
		PostID      string `json:"post_id"`
		Days        int    `json:"days"`
	}](args)
	if err != nil {
		return nil, err
	}
	if input.Days == 0 {
		input.Days = 30
	}
	// callTrackedLinkTool already required read access to this Workspace.
	report, err := trackedlinks.Report(ctx, h.db, trackedlinks.ReportFilter{Actor: middleware.Actor(ctx), WorkspaceID: input.WorkspaceID, LinkID: input.LinkID, PublicationID: input.PostID, Days: input.Days})
	switch {
	case errors.Is(err, trackedlinks.ErrNotFound):
		return nil, huma.Error404NotFound("Link or post not found")
	case errors.Is(err, trackedlinks.ErrInvalid):
		return nil, huma.Error400BadRequest("Choose a link or a post and 7, 30, 90 or 365 days")
	case err != nil:
		return nil, huma.NewError(http.StatusInternalServerError, "Could not load link results")
	}
	return report, nil
}
