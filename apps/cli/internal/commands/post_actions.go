package commands

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/config"
)

const (
	defaultTikTokMethod  = "DIRECT_POST"
	defaultTikTokPrivacy = "SELF_ONLY"
)

type postFormatFlags struct {
	profile          string
	title            string
	url              string
	description      string
	caption          string
	videoTitle       string
	videoDescription string
	privacy          string
	tiktokMethod     string
	tiktokPrivacy    string
}

func addPostActionCommands(cmd *cobra.Command) {
	cmd.AddCommand(newPostVariantsCmd())
	cmd.AddCommand(newPostReplyCmd())
	cmd.AddCommand(newPostValidateCmd())
	cmd.AddCommand(newPostScheduleCmd())
	cmd.AddCommand(newDirectPostActionCmd("cancel <post-id>", "Cancel a scheduled post", (*api.Client).CancelPublication, false))
	cmd.AddCommand(newDirectPostActionCmd("publish-now <post-id>", "Queue a post for immediate publishing", (*api.Client).PublishPublicationNow, true))
	cmd.AddCommand(newPostRetryCmd())
	cmd.AddCommand(newPostDeleteVariantCmd())
	cmd.AddCommand(newPostEventsCmd())
	cmd.AddCommand(newPostCommentsCmd())
	cmd.AddCommand(newPostReplyCommentCmd())
	cmd.AddCommand(newPostCommentActionCmd("hide-comment <comment-id>", "Hide a provider comment", (*api.Client).HideComment))
	cmd.AddCommand(newPostDeleteCommentCmd())
}

func newPostVariantsCmd() *cobra.Command {
	var file string
	cmd := &cobra.Command{
		Use:   "variants <post-id>",
		Short: "Replace destination-specific variants from JSON",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if strings.TrimSpace(file) == "" {
				return fmt.Errorf("--file is required")
			}
			payload, err := contentFromFlags("", file)
			if err != nil {
				return err
			}
			var renditions []api.RenditionInput
			if err := json.Unmarshal([]byte(payload), &renditions); err != nil {
				return fmt.Errorf("decode variants JSON: %w", err)
			}
			if len(renditions) == 0 {
				return fmt.Errorf("variants JSON must contain at least one item")
			}
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			current, err := client.GetPublication(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			publication, err := client.UpsertPublicationRenditions(cmd.Context(), args[0], current.Revision, renditions)
			if err != nil {
				return err
			}
			return printPublicationSummary(cfg, publication)
		},
	}
	cmd.Flags().StringVar(&file, "file", "", "JSON array of variants, or '-' for stdin")
	return cmd
}

func replyContent(body, file string) (string, error) {
	content, err := contentFromFlags(body, file)
	if err == nil && strings.TrimSpace(content) == "" {
		return "", fmt.Errorf("--body or --file is required")
	}
	return content, err
}

func newPostReplyCmd() *cobra.Command {
	var body, file, parentID, schedule string
	cmd := &cobra.Command{
		Use:   "reply <variant-id>",
		Short: "Queue an explicit reply to a published variant",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			content, err := replyContent(body, file)
			if err != nil {
				return err
			}
			cfg, client, workspaceID, settings, err := postRuntime(cmd)
			if err != nil {
				return err
			}
			runAt, _, err := parseScheduleFlag(cmd, client, workspaceID, schedule, settings.Timezone)
			if err != nil {
				return err
			}
			result, err := client.ReplyToRendition(cmd.Context(), args[0], api.RenditionReplyInput{Body: content, ParentID: parentID, RunAt: runAt})
			if err != nil {
				return err
			}
			return printPublicationAction(cfg, result.Message, result.JobID)
		},
	}
	cmd.Flags().StringVar(&body, "body", "", "reply text")
	cmd.Flags().StringVar(&file, "file", "", "read reply text from file or '-' for stdin")
	cmd.Flags().StringVar(&parentID, "parent-id", "", "external provider post or comment ID")
	cmd.Flags().StringVar(&schedule, "at", "", "optional reply schedule time")
	return cmd
}

func newPostValidateCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "validate <post-id>",
		Short: "Validate a post",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			result, err := client.ValidatePublication(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(result)
			}
			p.Printf("valid\t%t", result.Valid)
			for _, issue := range result.Issues {
				message := cmp.Or(issue.FallbackMessage, issue.Message, issue.Code)
				location := []string{
					issue.Provider, cmp.Or(issue.OutputProfile, issue.Profile),
					issue.Scope, cmp.Or(issue.ScopeID, issue.MediaID, issue.SegmentID), issue.Field,
				}
				location = slices.DeleteFunc(location, func(s string) bool { return s == "" })
				if len(location) > 0 {
					message += " (" + strings.Join(location, " ") + ")"
				}
				p.Printf("%s\t%s\t%s", issue.Severity, issue.Code, message)
			}
			return nil
		},
	}
}

func newPostScheduleCmd() *cobra.Command {
	var at string
	cmd := &cobra.Command{
		Use:   "schedule <post-id>",
		Short: "Schedule an existing post",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if strings.TrimSpace(at) == "" {
				return fmt.Errorf("--at is required")
			}
			cfg, client, workspaceID, settings, err := postRuntime(cmd)
			if err != nil {
				return err
			}
			scheduledAt, label, err := parseScheduleFlag(cmd, client, workspaceID, at, settings.Timezone)
			if err != nil {
				return err
			}
			if scheduledAt == nil {
				return fmt.Errorf("--at is required")
			}
			if err := confirmNaturalSchedule(cfg.Yes, scheduledAt, label); err != nil {
				return err
			}
			current, err := client.GetPublication(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			updated, err := client.UpdatePublication(cmd.Context(), args[0], api.UpdatePublicationInput{
				ExpectedRevision: current.Revision,
				ScheduledAt:      scheduledAt,
			})
			if err != nil {
				return err
			}
			// Schedule the revision written by the update, not the one read above.
			result, err := client.SchedulePublication(cmd.Context(), args[0], updated.Revision)
			if err != nil {
				return err
			}
			return printerFrom(cfg).Resultf(result, "%s\t%s", result.Message, emptyDash(result.JobID))
		},
	}
	cmd.Flags().StringVar(&at, "at", "", "schedule time, natural language, or next-slot")
	return cmd
}

func newDirectPostActionCmd(
	use, short string,
	action func(*api.Client, context.Context, string, int) (*api.PublicationActionOutput, error),
	showJobID bool,
) *cobra.Command {
	return &cobra.Command{
		Use:   use,
		Short: short,
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			ctx, id := cmd.Context(), args[0]
			current, err := client.GetPublication(ctx, id)
			if err != nil {
				return err
			}
			result, err := action(client, ctx, id, current.Revision)
			if err != nil {
				return err
			}
			p := printerFrom(cfg)
			if showJobID {
				return p.Resultf(result, "%s\t%s", result.Message, emptyDash(result.JobID))
			}
			return p.Resultf(result, "%s", result.Message)
		},
	}
}

func newPostRetryCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "retry <post-id> <account-id>",
		Short: "Retry one failed post destination",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			result, err := client.RetryPublicationRendition(cmd.Context(), args[0], args[1])
			if err != nil {
				return err
			}
			return printPublicationAction(cfg, result.Message, result.JobID)
		},
	}
}

func newPostDeleteVariantCmd() *cobra.Command {
	var confirm bool
	cmd := &cobra.Command{
		Use:   "delete-variant <post-id> <account-id>",
		Short: "Permanently delete one saved post destination",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			if !confirm {
				return fmt.Errorf("--confirm is required to delete a saved destination")
			}
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			current, err := client.GetPublication(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			result, err := client.DeletePublicationRendition(cmd.Context(), args[0], args[1], current.Revision)
			if err != nil {
				return err
			}
			return printPublicationAction(cfg, result.Message, "")
		},
	}
	cmd.Flags().BoolVar(&confirm, "confirm", false, "confirm permanent destination deletion")
	return cmd
}

func newPostEventsCmd() *cobra.Command {
	var limit int
	cmd := &cobra.Command{
		Use:   "events <post-id>",
		Short: "List post lifecycle events",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			events, err := client.ListPublicationEvents(cmd.Context(), args[0], limit)
			if err != nil {
				return err
			}
			return printList(cfg, events, []string{"CREATED", "TYPE", "STATUS", "VARIANT", "MESSAGE"}, "", func(event api.PublicationLifecycleEvent) []string {
				return []string{
					event.CreatedAt,
					event.Type,
					event.Status,
					emptyDash(event.RenditionID),
					event.Message,
				}
			})
		},
	}
	cmd.Flags().IntVar(&limit, "limit", 0, "maximum number of events to return")
	return cmd
}

func newPostCommentsCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "comments <variant-id>",
		Short: "List comments for a published variant",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			comments, err := client.ListRenditionComments(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			return printList(cfg, comments, []string{"ID", "AUTHOR", "HIDDEN", "ACTIONS", "TEXT"}, "", func(comment api.Comment) []string {
				return []string{
					comment.ID,
					emptyDash(comment.AuthorName),
					yesNo(comment.Hidden),
					commentActions(comment),
					preview(comment.Text, 80),
				}
			})
		},
	}
}

func newPostReplyCommentCmd() *cobra.Command {
	var body, file string
	cmd := &cobra.Command{
		Use:   "reply-comment <comment-id>",
		Short: "Reply to a provider comment",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			content, err := replyContent(body, file)
			if err != nil {
				return err
			}
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			result, err := client.ReplyToComment(cmd.Context(), args[0], content)
			if err != nil {
				return err
			}
			return printCommentAction(cfg, result)
		},
	}
	cmd.Flags().StringVar(&body, "body", "", "reply text")
	cmd.Flags().StringVar(&file, "file", "", "read reply text from file or '-' for stdin")
	return cmd
}

func newPostDeleteCommentCmd() *cobra.Command {
	cmd := newPostCommentActionCmd("delete-comment <comment-id>", "Delete a provider comment", (*api.Client).DeleteComment)
	cmd.Flags().Bool("confirm", false, "confirm permanent provider deletion")
	cmd.PreRunE = func(cmd *cobra.Command, _ []string) error {
		confirmed, _ := cmd.Flags().GetBool("confirm")
		if !confirmed {
			return fmt.Errorf("--confirm is required to delete a provider comment")
		}
		return nil
	}
	return cmd
}

func newPostCommentActionCmd(use, short string, action func(*api.Client, context.Context, string) (*api.CommentActionOutput, error)) *cobra.Command {
	return &cobra.Command{
		Use: use, Short: short, Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			result, err := action(client, cmd.Context(), args[0])
			if err != nil {
				return err
			}
			return printCommentAction(cfg, result)
		},
	}
}

func printPublicationAction(cfg *config.Runtime, message, jobID string) error {
	result := api.PublicationActionOutput{Message: message, JobID: jobID}
	return printerFrom(cfg).Resultf(result, "%s\t%s", message, emptyDash(jobID))
}

func printCommentAction(cfg *config.Runtime, result *api.CommentActionOutput) error {
	return printerFrom(cfg).Resultf(result, "%s\t%s", result.Message, emptyDash(result.ID))
}

func printPublicationSummary(cfg *config.Runtime, publication *api.Publication) error {
	p := printerFrom(cfg)
	if cfg.AsJSON {
		return p.PrintJSON(publication)
	}
	p.Table([]string{"FIELD", "VALUE"}, [][]string{
		{"id", publication.ID},
		{"workspace_id", publication.WorkspaceID},
		{"status", publication.Status},
		{"revision", strconv.Itoa(publication.Revision)},
		{"profile", publication.ContentProfile},
		{"scheduled_at", scheduleLabel(publication.ScheduledAt)},
		{"title", publication.Title},
		{"variant_count", strconv.Itoa(len(publication.Renditions))},
	})
	for _, rendition := range publication.Renditions {
		p.Printf("variant %s\t%s\t%s\t%s", rendition.ID, rendition.Platform, rendition.Status, emptyDash(rendition.ErrorMessage))
	}
	return nil
}

func publicationSourceText(profile, content string, flags postFormatFlags) string {
	switch profile {
	case "image_post", "carousel", "story", "short_video", "long_video":
		return firstNonEmpty(flags.videoDescription, flags.description, flags.caption, content, flags.videoTitle, flags.title)
	default:
		return firstNonEmpty(content, flags.description, flags.caption, flags.title)
	}
}

func publicationTitle(profile, sourceText string, flags postFormatFlags) string {
	if profile == "short_video" || profile == "long_video" {
		return firstNonEmpty(flags.title, flags.videoTitle, firstLineCLI(sourceText), "Untitled post")
	}
	return firstNonEmpty(flags.title, firstLineCLI(sourceText), "Untitled post")
}

func buildPublicationRenditions(profile, content string, flags postFormatFlags, accounts []api.SocialAccount, accountIDs []string, media []api.PublicationMediaInput) []api.RenditionInput {
	if len(accountIDs) == 0 {
		return nil
	}
	accountsByID := make(map[string]api.SocialAccount, len(accounts))
	for _, account := range accounts {
		accountsByID[account.ID] = account
	}
	renditions := make([]api.RenditionInput, 0, len(accountIDs))
	for _, accountID := range accountIDs {
		account, ok := accountsByID[accountID]
		if !ok {
			continue
		}
		body, title, description := publicationFieldsForAccount(account.Platform, profile, content, flags)
		renditions = append(renditions, api.RenditionInput{
			SocialAccountID: account.ID,
			Profile:         profile,
			Body:            body,
			Title:           title,
			Description:     description,
			Settings:        publicationSettingsForAccount(account, profile, flags, title, description),
			Media:           append([]api.PublicationMediaInput(nil), media...),
		})
	}
	return renditions
}

func publicationFieldsForAccount(platform, profile, content string, flags postFormatFlags) (string, string, string) {
	if platform == "youtube" && isVideoProfile(profile) {
		title := firstNonEmpty(flags.videoTitle, flags.title, firstLineCLI(flags.videoDescription), firstLineCLI(flags.description), firstLineCLI(content), "Untitled video")
		description := firstNonEmpty(flags.videoDescription, flags.description, content, flags.caption)
		return description, title, description
	}

	switch profile {
	case "link_share":
		return firstNonEmpty(content, flags.caption, flags.description), flags.title, flags.description
	case "image_post", "carousel", "story", "short_video", "long_video":
		return firstNonEmpty(flags.caption, content, flags.description), flags.title, flags.description
	default:
		return content, flags.title, flags.description
	}
}

func publicationSettingsForAccount(account api.SocialAccount, profile string, flags postFormatFlags, title, description string) map[string]interface{} {
	platform := account.Platform
	settings := map[string]interface{}{}
	if profile == "link_share" && flags.url != "" {
		if platform == "bluesky" {
			settings["link_url"] = flags.url
			if title != "" {
				settings["link_title"] = title
			}
			if description != "" {
				settings["link_description"] = description
			}
		} else {
			settings["url"] = flags.url
		}
	}

	if platform == "youtube" && isVideoProfile(profile) {
		settings["privacy"] = cmp.Or(flags.privacy, "private")
		if title != "" {
			settings["title"] = title
		}
		if description != "" {
			settings["description"] = description
		}
	}

	if platform == "tiktok" && (profile == "short_video" || profile == "carousel") {
		// Zernio has no posting-method choice, and its audiences depend on the
		// creator and media type, so only send what the author chose.
		if account.PublishingBackend == "zernio" {
			if flags.tiktokMethod != "" {
				settings["content_posting_method"] = flags.tiktokMethod
			}
			if flags.tiktokPrivacy != "" {
				settings["privacy_level"] = flags.tiktokPrivacy
			}
		} else {
			settings["content_posting_method"] = cmp.Or(flags.tiktokMethod, defaultTikTokMethod)
			settings["privacy_level"] = cmp.Or(flags.tiktokPrivacy, defaultTikTokPrivacy)
		}
	}

	if platform == "instagram" && profile == "short_video" {
		settings["is_reel"] = true
	}

	if len(settings) == 0 {
		return nil
	}
	return settings
}

func isVideoProfile(profile string) bool {
	return profile == "short_video" || profile == "long_video"
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func firstLineCLI(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	return strings.TrimSpace(line)
}

func commentActions(comment api.Comment) string {
	actions := make([]string, 0, 3)
	if comment.CanReply {
		actions = append(actions, "reply")
	}
	if comment.CanHide {
		actions = append(actions, "hide")
	}
	if comment.CanDelete {
		actions = append(actions, "delete")
	}
	if len(actions) == 0 {
		return "-"
	}
	return strings.Join(actions, ",")
}

func readOptionalPublicationSegments(file string) ([]api.PublicationSegmentInput, error) {
	if file == "" {
		return nil, nil
	}
	payload, err := contentFromFlags("", file)
	if err != nil {
		return nil, err
	}
	var segments []api.PublicationSegmentInput
	decoder := json.NewDecoder(strings.NewReader(payload))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&segments); err != nil {
		return nil, fmt.Errorf("decode post segments: %w", err)
	}
	if len(segments) == 0 {
		return nil, fmt.Errorf("segments JSON must contain at least one item")
	}
	return segments, nil
}
