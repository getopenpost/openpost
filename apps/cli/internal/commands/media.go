package commands

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
)

func newMediaCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "media",
		Short: "Upload and list media attachments",
	}
	cmd.AddCommand(newMediaUploadCmd())
	cmd.AddCommand(newMediaListCmd())
	cmd.AddCommand(newMediaPrepareCmd())
	cmd.AddCommand(newMediaUpdateCmd())
	cmd.AddCommand(newMediaUsageCmd())
	cmd.AddCommand(newMediaStorageCmd())
	cmd.AddCommand(newMediaDeleteCmd())
	return cmd
}

func newMediaUpdateCmd() *cobra.Command {
	var altText string
	cmd := &cobra.Command{
		Use:   "update <media-id>",
		Short: "Update media alt text",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if !cmd.Flags().Changed("alt") {
				return fmt.Errorf("--alt is required; pass an empty value to clear alt text")
			}
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			if err := client.UpdateMedia(cmd.Context(), args[0], altText); err != nil {
				return err
			}
			return printerFrom(cfg).Resultf(map[string]string{
				"id":       args[0],
				"alt_text": altText,
				"status":   "updated",
			}, "Updated alt text for media %s.", args[0])
		},
	}
	cmd.Flags().StringVar(&altText, "alt", "", "alt text; pass an empty value to clear it")
	return cmd
}

func newMediaUsageCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "usage <media-id>",
		Short: "List content that uses a media attachment",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			usage, err := client.GetMediaUsage(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(usage)
			}
			if len(usage.Usage) == 0 {
				p.Printf("Media %s is not in use.", args[0])
				return nil
			}
			rows := make([][]string, 0, len(usage.Usage))
			for _, item := range usage.Usage {
				rows = append(rows, []string{
					item.Kind,
					item.ID,
					emptyDash(item.Label),
					emptyDash(item.Status),
					emptyDash(item.ScheduledAt),
				})
			}
			p.Table([]string{"KIND", "ID", "LABEL", "STATUS", "SCHEDULED"}, rows)
			return nil
		},
	}
}

func newMediaStorageCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "storage",
		Short: "Show media storage usage",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, workspaceID, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			storage, err := client.GetMediaStorage(cmd.Context(), workspaceID)
			if err != nil {
				return err
			}
			return printerFrom(cfg).ResultTable(storage,
				[]string{"USED BYTES", "ASSETS", "INTERNAL BYTES", "LIMIT BYTES", "DIRECT UPLOAD"},
				[][]string{{
					strconv.FormatInt(storage.UsedBytes, 10),
					strconv.Itoa(storage.AssetCount),
					strconv.FormatInt(storage.InternalBytes, 10),
					strconv.FormatInt(storage.LimitBytes, 10),
					yesNo(storage.DirectUploadSupported),
				}},
			)
		},
	}
}

func newMediaDeleteCmd() *cobra.Command {
	return newConfirmedDeleteCmd(
		"delete <media-id>",
		"Delete an unused media attachment",
		"media",
		(*api.Client).DeleteMedia,
	)
}

func newMediaUploadCmd() *cobra.Command {
	var altText string

	cmd := &cobra.Command{
		Use:   "upload <file>",
		Short: "Upload a media file",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, workspaceID, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			if !cfg.AsJSON && !cfg.Quiet && isTerminal(cmd.ErrOrStderr()) {
				client.UploadProgress = func(sent, total int64) {
					fmt.Fprintf(cmd.ErrOrStderr(), "\rUploading %d%%", sent*100/max(total, 1))
					if sent >= total {
						fmt.Fprintln(cmd.ErrOrStderr())
					}
				}
			}
			media, err := client.UploadMedia(cmd.Context(), workspaceID, args[0], altText)
			if err != nil {
				return err
			}
			return printerFrom(cfg).ResultTable(media, []string{"ID", "URL", "ALT"}, [][]string{{
				media.ID,
				media.URL,
				emptyDash(media.AltText),
			}})
		},
	}
	cmd.Flags().StringVar(&altText, "alt", "", "alt text for the uploaded media")
	return cmd
}

func newMediaListCmd() *cobra.Command {
	var input api.ListMediaInput
	var page bool

	cmd := &cobra.Command{
		Use:   "list",
		Short: "List media attachments",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, workspaceID, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			input.WorkspaceID = workspaceID
			media, err := client.ListMediaPage(cmd.Context(), input)
			if err != nil {
				return err
			}
			if page {
				return printerFrom(cfg).PrintJSON(media)
			}
			return printList(cfg, media.Items, []string{"ID", "FILENAME", "SIZE", "ALT", "CREATED"}, "No media matches this request.", func(item api.MediaListItem) []string {
				return []string{
					item.ID,
					emptyDash(item.OriginalFilename),
					strconv.FormatInt(item.Size, 10),
					emptyDash(item.AltText),
					emptyDash(item.CreatedAt),
				}
			})
		},
	}
	flags := cmd.Flags()
	flags.StringVar(&input.Filter, "filter", "", "all, used, unused or favorites")
	flags.StringVar(&input.Sort, "sort", "", "newest, oldest, name, size or recently_used")
	flags.StringVar(&input.Search, "search", "", "search filenames, alt text and tags")
	flags.StringVar(&input.Type, "type", "", "dominant media type")
	flags.StringVar(&input.Source, "source", "", "media source")
	flags.StringVar(&input.AssetKind, "asset-kind", "", "asset role (default library, use all for every role)")
	flags.StringVar(&input.Lifecycle, "lifecycle", "", "library, temporary, trash or all")
	flags.StringVar(&input.Aspect, "aspect", "", "square, portrait or landscape")
	flags.StringVar(&input.TagID, "tag-id", "", "require a tag ID")
	flags.StringVar(&input.TagIDs, "tag-ids", "", "require all comma-separated tag IDs")
	flags.BoolVar(&input.Untagged, "untagged", false, "only media without tags")
	flags.IntVar(&input.MinWidth, "min-width", 0, "minimum width in pixels")
	flags.IntVar(&input.MaxWidth, "max-width", 0, "maximum width in pixels")
	flags.IntVar(&input.MinHeight, "min-height", 0, "minimum height in pixels")
	flags.IntVar(&input.MaxHeight, "max-height", 0, "maximum height in pixels")
	flags.StringVar(&input.DateFrom, "date-from", "", "created on or after this UTC date (YYYY-MM-DD)")
	flags.StringVar(&input.DateTo, "date-to", "", "created on or before this UTC date (YYYY-MM-DD)")
	addListPaging(cmd, &page, &input.Limit, &input.Offset, nil)
	return cmd
}

func newMediaPrepareCmd() *cobra.Command {
	var account, format, settingsFile, alt string
	cmd := &cobra.Command{Use: "prepare-image <media-id>", Short: "Fit a separate image copy for one destination", Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		cfg, client, workspaceID, _, err := postRuntime(cmd)
		if err != nil {
			return err
		}
		ids, _, err := resolvePostAccounts(cmd, client, workspaceID, []string{account})
		if err != nil {
			return err
		}
		input := api.PrepareMediaImageInput{AccountID: ids[0], OutputProfile: format, AltText: changedFlag(cmd, "alt", alt)}
		if strings.TrimSpace(settingsFile) != "" {
			data, err := contentFromFlags(cmd, "", settingsFile)
			if err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(data), &input.Settings); err != nil {
				return fmt.Errorf("decode destination settings: %w", err)
			}
		}
		result, err := client.PrepareMediaImage(cmd.Context(), args[0], input)
		if err != nil {
			return err
		}
		return printerFrom(cfg).Resultf(result, "Ready image copy: %s. Attach this media ID explicitly. Original retained.", result.Media.ID)
	}}
	cmd.Flags().StringVar(&account, "account", "", "Connected account ID or slug")
	cmd.Flags().StringVar(&format, "output-profile", "", "Explicit destination format from capabilities")
	cmd.Flags().StringVar(&settingsFile, "settings-file", "", "Destination settings JSON file, or - for stdin")
	cmd.Flags().StringVar(&alt, "alt", "", "Alt text for the fitted copy; pass an empty value to clear")
	_ = cmd.MarkFlagRequired("account")
	_ = cmd.MarkFlagRequired("output-profile")
	return cmd
}

func isTerminal(out io.Writer) bool {
	file, ok := out.(*os.File)
	if !ok {
		return false
	}
	info, err := file.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}
