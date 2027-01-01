package handlers

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/screenshottemplates"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/themes"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
	"golang.org/x/text/language"
	"golang.org/x/text/message"
)

const (
	weekCardSource           = "week_card"
	weekCardsPerMinute       = 240
	weekCardFacts            = 4
	weekCardColors           = 4
	weekCardMinimumContrast  = 2.5
	errWeekCardNothingToShow = "this week has no numbers to show yet"
)

// WeekHandler serves one Workspace week and draws it as a picture.
type WeekHandler struct {
	db        *bun.DB
	auth      middleware.Authenticator
	analytics *analyticsservice.Service
	renderer  *ScreenshotTemplateRenderer
	themes    *themes.Service
	limiter   *ratelimit.Limiter
}

func NewWeekHandler(db *bun.DB, auth middleware.Authenticator, analytics *analyticsservice.Service, renderer *ScreenshotTemplateRenderer) *WeekHandler {
	return &WeekHandler{db: db, auth: auth, analytics: analytics, renderer: renderer, themes: themes.New(db), limiter: ratelimit.New()}
}

type GetWeekInput struct {
	WorkspaceID string `query:"workspace_id" required:"true" doc:"Workspace ID"`
	Date        string `query:"date" doc:"Any local day of the week, as YYYY-MM-DD. Defaults to the last whole week."`
}

type GetWeekOutput struct{ Body analyticsservice.Week }

// WeekCardOptions choose what the picture shows. The numbers are always read
// from the Workspace, never taken from the request.
type WeekCardOptions struct {
	WorkspaceID   string         `json:"workspace_id" minLength:"1"`
	Date          string         `json:"date,omitempty" doc:"Any local day of the week, as YYYY-MM-DD. Defaults to the last whole week."`
	Shape         string         `json:"shape" enum:"square,portrait,landscape" doc:"1:1, 4:5 or 16:9"`
	Appearance    string         `json:"appearance" enum:"light,dark"`
	HideFollowers bool           `json:"hide_followers,omitempty"`
	HideNames     bool           `json:"hide_names,omitempty" doc:"Leave out the Workspace name and logo"`
	HideChange    bool           `json:"hide_change,omitempty" doc:"Leave out the comparison with the week before"`
	HideMark      bool           `json:"hide_mark,omitempty" doc:"Leave out the OpenPost mark"`
	Locale        string         `json:"locale,omitempty" maxLength:"35" doc:"BCP 47 locale of the numbers. Defaults to English."`
	Labels        WeekCardLabels `json:"labels" doc:"The words on the picture, in the reader's language"`
}

type WeekCardLabels struct {
	Period    string   `json:"period" minLength:"1" maxLength:"60" doc:"The dates of the week"`
	Seen      string   `json:"seen" minLength:"1" maxLength:"80"`
	Sent      string   `json:"sent" minLength:"1" maxLength:"80"`
	Followers string   `json:"followers" minLength:"1" maxLength:"80"`
	Streak    string   `json:"streak" minLength:"1" maxLength:"80"`
	Answered  string   `json:"answered" minLength:"1" maxLength:"80"`
	Versus    string   `json:"versus" minLength:"1" maxLength:"80" doc:"Follows the percent change, such as: on the week before"`
	Days      []string `json:"days" minItems:"7" maxItems:"7" nullable:"false" doc:"Short names of the days, first day of the week first"`
}

type PreviewWeekCardInput struct{ Body WeekCardOptions }

type PreviewWeekCardOutput struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		MIMEType   string `json:"mime_type"`
		DataBase64 string `json:"data_base64" doc:"Base64-encoded PNG at its publishing size. Exports hold the same pixels."`
		Width      int    `json:"width"`
		Height     int    `json:"height"`
		// What a reader who cannot see the picture needs to be told.
		Facts  []string `json:"facts" nullable:"false" doc:"What the picture says, largest first, such as: 1,204 post views"`
		Change string   `json:"change,omitempty" doc:"How the first fact compares with the week before"`
	}
}

type ExportWeekCardInput struct {
	Body struct {
		WeekCardOptions
		AltText string `json:"alt_text,omitempty" maxLength:"1500" doc:"Alt text saved with the image"`
	}
}

type ExportWeekCardOutput struct {
	Body struct {
		MediaID string `json:"media_id" doc:"The picture in the Media library"`
	}
}

func (h *WeekHandler) RegisterRoutes(api huma.API) {
	operation := func(id, method, path, summary string, codes ...int) huma.Operation {
		return huma.Operation{OperationID: id, Method: method, Path: path, Summary: summary, Tags: []string{tagAnalytics},
			MaxBodyBytes: 16 * 1024, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, Errors: codes}
	}
	huma.Register(api, operation("get-analytics-week", http.MethodGet, "/analytics/week", "Read one week of a workspace", 400, 403), h.get)
	huma.Register(api, operation("preview-week-card", http.MethodPost, "/analytics/week/card", "Draw a week as a picture", 400, 403, 409, 422, 429, 503), h.preview)
	huma.Register(api, operation("export-week-card", http.MethodPost, "/analytics/week/card/exports", "Save the picture of a week to Media", 400, 403, 409, 422, 429, 503), h.export)
}

func (h *WeekHandler) read(ctx context.Context, workspaceID, date string, level workspaceaccess.Level) (analyticsservice.Week, error) {
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, middleware.GetUserID(ctx), level); err != nil {
		return analyticsservice.Week{}, err
	}
	if h.analytics == nil {
		return analyticsservice.Week{}, huma.Error503ServiceUnavailable("analytics is not configured")
	}
	week, err := h.analytics.Week(ctx, workspaceID, strings.TrimSpace(date))
	if errors.Is(err, analyticsservice.ErrInvalidWeek) {
		return week, huma.Error400BadRequest(err.Error())
	}
	if err != nil {
		return week, huma.Error500InternalServerError("failed to read the week")
	}
	return week, nil
}

func (h *WeekHandler) get(ctx context.Context, input *GetWeekInput) (*GetWeekOutput, error) {
	week, err := h.read(ctx, input.WorkspaceID, input.Date, workspaceaccess.LevelRead)
	if err != nil {
		return nil, err
	}
	return &GetWeekOutput{Body: week}, nil
}

func (h *WeekHandler) preview(ctx context.Context, input *PreviewWeekCardInput) (*PreviewWeekCardOutput, error) {
	card, picture, data, err := h.draw(ctx, input.Body, workspaceaccess.LevelRead)
	if err != nil {
		return nil, err
	}
	out := &PreviewWeekCardOutput{CacheControl: "no-store"}
	out.Body.MIMEType, out.Body.DataBase64 = "image/png", base64.StdEncoding.EncodeToString(data)
	out.Body.Width, out.Body.Height = picture.Rect.Dx(), picture.Rect.Dy()
	out.Body.Change, out.Body.Facts = card.Change, make([]string, 0, len(card.Facts))
	for _, fact := range card.Facts {
		out.Body.Facts = append(out.Body.Facts, fact.Value+" "+fact.Label)
	}
	return out, nil
}

func (h *WeekHandler) export(ctx context.Context, input *ExportWeekCardInput) (*ExportWeekCardOutput, error) {
	altText := strings.TrimSpace(input.Body.AltText)
	if utf8.RuneCountInString(altText) > maxTemplateAltText || hasMemeControl(altText, false) {
		return nil, huma.Error400BadRequest("alt text is invalid")
	}
	if h.renderer == nil || h.renderer.media == nil {
		return nil, huma.Error503ServiceUnavailable("media storage is not configured")
	}
	ctx, releaseBuffer, err := reserveUploadBuffer(ctx, middleware.GetUserID(ctx), MaxBufferedMediaUploadBytes)
	if err != nil {
		return nil, err
	}
	defer releaseBuffer()
	_, _, data, err := h.draw(ctx, input.Body.WeekCardOptions, workspaceaccess.LevelEdit)
	if err != nil {
		return nil, err
	}
	saved, err := h.renderer.media.processUploadBytes(ctx, mediaUploadBytesInput{
		WorkspaceID: input.Body.WorkspaceID, Filename: "week-" + input.Body.Shape + ".png", DeclaredMimeType: "image/png",
		Size: int64(len(data)), Content: data, AltText: altText, Source: weekCardSource, AssetKind: "library", RetentionClass: "library",
	})
	if err != nil {
		return nil, err
	}
	out := &ExportWeekCardOutput{}
	out.Body.MediaID, _ = saved["id"].(string)
	return out, nil
}

// draw is the one path from options to pixels, so a preview, a download and a
// posted picture are the same bytes.
func (h *WeekHandler) draw(ctx context.Context, options WeekCardOptions, level workspaceaccess.Level) (card screenshottemplates.WeekCard, picture *image.RGBA, data []byte, err error) {
	week, err := h.read(ctx, options.WorkspaceID, options.Date, level)
	if err != nil {
		return card, nil, nil, err
	}
	if !h.limiter.Allow(ratelimit.Per("week-card", weekCardsPerMinute, time.Minute), middleware.UserCaller(ctx)) {
		return card, nil, nil, huma.Error429TooManyRequests("too many pictures at once; try again shortly")
	}
	card = weekCardFrom(week, options)
	if len(card.Facts) == 0 {
		return card, nil, nil, huma.Error409Conflict(errWeekCardNothingToShow)
	}
	if err := h.brand(ctx, options, &card); err != nil {
		return card, nil, nil, err
	}
	release, err := acquireTemplateRender(ctx)
	if err != nil {
		return card, nil, nil, err
	}
	defer release()
	picture, err = screenshottemplates.RenderWeek(ctx, card)
	if err != nil {
		return card, nil, nil, huma.Error500InternalServerError("failed to draw the week")
	}
	data, err = screenshottemplates.EncodePNG(picture)
	if err != nil {
		return card, nil, nil, huma.Error500InternalServerError("failed to encode the picture")
	}
	return card, picture, data, nil
}

// weekCardFrom picks the facts worth showing, largest first. Nothing measured
// and nothing gained both stay off the picture.
func weekCardFrom(week analyticsservice.Week, options WeekCardOptions) screenshottemplates.WeekCard {
	tag, err := language.Parse(options.Locale)
	if err != nil {
		tag = language.English
	}
	printer := message.NewPrinter(tag)
	number := func(value int64) string { return printer.Sprintf("%d", value) }
	labels := options.Labels
	card := screenshottemplates.WeekCard{Shape: options.Shape, Period: labels.Period, DayLabels: labels.Days, Mark: !options.HideMark}
	add := func(value, label string, bars []int64) {
		card.Facts = append(card.Facts, screenshottemplates.WeekFact{Value: value, Label: label, Bars: bars})
	}
	// The first count leads the picture, so its days and its change do too.
	count := func(count *analyticsservice.DayCount, label string) {
		if count == nil || count.Value <= 0 {
			return
		}
		if len(card.Facts) == 0 {
			card.Peak = number(slices.Max(count.Daily))
			if !options.HideChange {
				card.Change = weekChange(*count, number, labels.Versus)
			}
		}
		add(number(count.Value), label, count.Daily)
	}
	count(week.Seen, labels.Seen)
	count(&week.Sent, labels.Sent)
	answersLead := len(card.Facts) == 0
	if answersLead {
		count(week.Answered, labels.Answered)
	}
	if week.Growth != nil && week.Growth.Gained > 0 && !options.HideFollowers {
		add("+"+number(week.Growth.Gained), labels.Followers, nil)
	}
	if week.Streak.Weeks > 1 {
		add(number(int64(week.Streak.Weeks)), labels.Streak, week.Streak.Recent)
	}
	if !answersLead {
		count(week.Answered, labels.Answered)
	}
	card.Facts = card.Facts[:min(len(card.Facts), weekCardFacts)]
	return card
}

// weekChange is empty when there is nothing to compare with, and past ten
// times, where a percentage stops saying anything.
func weekChange(count analyticsservice.DayCount, number func(int64) string, versus string) string {
	if count.Previous == nil || *count.Previous <= 0 || count.Value >= 10*(*count.Previous) {
		return ""
	}
	change := int64(math.Round(float64(count.Value-*count.Previous) / float64(*count.Previous) * 100))
	sign := "+"
	if change < 0 {
		sign, change = "−", -change
	}
	return sign + number(change) + "% " + versus
}

// brand dresses the card in the Workspace theme, with the brand kit's own
// colors first where they can be seen on the paper.
func (h *WeekHandler) brand(ctx context.Context, options WeekCardOptions, card *screenshottemplates.WeekCard) error {
	theme, err := h.themes.Resolve(ctx, middleware.Actor(ctx), themes.ResolveInput{WorkspaceID: options.WorkspaceID, Scheme: themes.ColorScheme(options.Appearance)})
	if err != nil {
		return themeError(err)
	}
	colors := theme.Manifest.Colors
	palette := &card.Palette
	for _, role := range []struct {
		target *color.RGBA
		value  string
	}{{&palette.Paper, colors.Canvas}, {&palette.Ink, colors.Ink}, {&palette.Muted, colors.MutedInk}} {
		resolved, ok := themes.SRGB(role.value, colors.Canvas)
		if !ok {
			return huma.Error500InternalServerError("failed to read the workspace theme")
		}
		*role.target = resolved
	}

	kit, workspace := models.BrandKit{}, models.Workspace{}
	if err := h.db.NewSelect().Model(&workspace).Column("name").Where("id = ?", options.WorkspaceID).Scan(ctx); err != nil {
		return huma.Error500InternalServerError("failed to load the workspace")
	}
	if err := h.db.NewSelect().Model(&kit).Column("colors_json", "logos_json").Where("workspace_id = ?", options.WorkspaceID).Limit(1).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return huma.Error500InternalServerError("failed to load the brand kit")
	}
	var brandColors []ImageEditorBrandColor
	var logos []ImageEditorBrandLogo
	if err := errors.Join(unmarshalList(kit.ColorsJSON, &brandColors), unmarshalList(kit.LogosJSON, &logos)); err != nil {
		return huma.Error500InternalServerError("failed to read the brand kit")
	}
	candidates := make([]string, 0, len(brandColors)+5)
	for _, brand := range brandColors {
		candidates = append(candidates, brand.Value)
	}
	candidates = append(candidates, colors.Chart1, colors.Chart2, colors.Chart3, colors.Chart4, colors.Chart5)
	palette.Bars = weekCardBars(candidates, colors.Canvas, palette.Paper, palette.Ink)
	if options.HideNames {
		return nil
	}
	card.Name = workspace.Name
	if len(logos) > 0 && h.renderer != nil {
		// A logo that cannot be read must not keep the week from being shared.
		if card.Logo, err = h.renderer.loadImage(ctx, options.WorkspaceID, logos[0].MediaID); err != nil {
			slog.WarnContext(ctx, "week card drawn without its logo", "workspace_id", options.WorkspaceID, "error", err)
			card.Logo = nil
		}
	}
	return nil
}

// weekCardBars keeps the first colors that can be seen on the paper.
func weekCardBars(candidates []string, canvas string, paper, ink color.RGBA) []color.RGBA {
	bars := make([]color.RGBA, 0, weekCardColors)
	for _, candidate := range candidates {
		resolved, ok := themes.SRGB(candidate, canvas)
		if ok && len(bars) < weekCardColors && !slices.Contains(bars, resolved) && themes.ContrastRatio(resolved, paper) >= weekCardMinimumContrast {
			bars = append(bars, resolved)
		}
	}
	if len(bars) == 0 {
		return []color.RGBA{ink}
	}
	return bars
}

func unmarshalList[T any](stored string, target *[]T) error {
	if stored == "" {
		return nil
	}
	return json.Unmarshal([]byte(stored), target)
}
