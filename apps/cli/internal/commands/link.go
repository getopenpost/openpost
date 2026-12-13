package commands

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"github.com/openpost/cli/internal/api"
	"github.com/spf13/cobra"
)

// Link commands manage the library only. They never rewrite a URL in a post.
func newLinkCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "link", Aliases: []string{"links"}, Short: "Create tracked links, QR codes and click reports"}
	cmd.AddCommand(newLinkListCmd(), newLinkCreateCmd(), newLinkUpdateCmd(), newLinkQRCmd(), newLinkReportCmd(), newLinkDomainCmd())
	return cmd
}

func newLinkListCmd() *cobra.Command {
	var search string
	var limit, offset int
	cmd := &cobra.Command{Use: "list", Short: "List tracked links with their 30-day clicks", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		if limit < 1 || limit > 200 || offset < 0 {
			return fmt.Errorf("--limit must be from 1 to 200 and --offset cannot be negative")
		}
		cfg, client, workspace, err := workspaceRuntime(cmd)
		if err != nil {
			return err
		}
		library, err := client.ListLinks(cmd.Context(), workspace, search, limit, offset)
		if err != nil {
			return err
		}
		return printerFrom(cfg).ResultTable(library, linkHeader, linkRows(library.Links))
	}}
	cmd.Flags().StringVar(&search, "search", "", "match title, campaign, tag, destination or short URL")
	cmd.Flags().IntVar(&limit, "limit", 50, "page size, from 1 to 200")
	cmd.Flags().IntVar(&offset, "offset", 0, "links to skip")
	return cmd
}

var linkHeader = []string{"ID", "SHORT URL", "STATUS", "CLICKS", "DESTINATION"}

func linkRows(links []api.Link) [][]string {
	rows := make([][]string, len(links))
	for i, link := range links {
		rows[i] = []string{link.ID, link.ShortURL, link.Status, strconv.FormatInt(link.Clicks, 10), link.Destination}
	}
	return rows
}

type linkFlags struct {
	title, campaign, expiresAt, nextDestination, switchAt string
	tags, targets                                         []string
}

func (f *linkFlags) register(cmd *cobra.Command) {
	cmd.Flags().StringVar(&f.title, "title", "", "name shown in the library")
	cmd.Flags().StringVar(&f.campaign, "campaign", "", "campaign name")
	cmd.Flags().StringSliceVar(&f.tags, "tag", nil, "tag; repeat or separate with commas")
	cmd.Flags().StringVar(&f.expiresAt, "expires-at", "", "RFC 3339 time when the link stops redirecting")
	cmd.Flags().StringVar(&f.nextDestination, "next-destination", "", "destination used from --switch-at")
	cmd.Flags().StringVar(&f.switchAt, "switch-at", "", "RFC 3339 time when --next-destination takes over")
	cmd.Flags().StringArrayVar(&f.targets, "target", nil, "weighted destination as WEIGHT=URL; repeat for a split link")
}

// apply copies only the flags the caller set, so an update keeps the rest.
func (f *linkFlags) apply(cmd *cobra.Command, link *api.LinkInput) error {
	for name, field := range map[string]struct {
		value  string
		target *string
	}{
		"title": {f.title, &link.Title}, "campaign": {f.campaign, &link.Campaign}, "expires-at": {f.expiresAt, &link.ExpiresAt},
		"next-destination": {f.nextDestination, &link.NextDestination}, "switch-at": {f.switchAt, &link.SwitchAt},
	} {
		if cmd.Flags().Changed(name) {
			*field.target = field.value
		}
	}
	if cmd.Flags().Changed("tag") {
		link.Tags = f.tags
	}
	if !cmd.Flags().Changed("target") {
		return nil
	}
	link.Targets = nil
	for _, raw := range f.targets {
		if raw == "" {
			continue
		}
		weight, destination, found := strings.Cut(raw, "=")
		value, err := strconv.Atoi(weight)
		if !found || err != nil {
			return fmt.Errorf("--target must be WEIGHT=URL, for example 70=https://example.com/a")
		}
		link.Targets = append(link.Targets, api.LinkTarget{URL: destination, Weight: value})
	}
	return nil
}

func newLinkCreateCmd() *cobra.Command {
	var flags linkFlags
	var domain, slug, file, requestID string
	cmd := &cobra.Command{
		Use: "create [destination]", Short: "Create one tracked link, or a batch from a JSON file", Args: cobra.MaximumNArgs(1),
		Long: "Create one tracked link, or up to 100 from a JSON array with --file (use - for stdin). A batch creates every link or none. The destination is kept exactly as given, and no post changes: paste the short URL where you want it. Reuse --request-id to retry the same links without creating duplicates.",
		RunE: func(cmd *cobra.Command, args []string) error {
			links, err := linksToCreate(cmd, args, file, api.LinkInput{Domain: domain, Slug: slug}, &flags)
			if err != nil {
				return err
			}
			cfg, client, workspace, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			if requestID == "" {
				requestID = "cli-" + rand.Text()
			}
			created, err := client.CreateLinks(cmd.Context(), workspace, requestID, links)
			if err != nil {
				return fmt.Errorf("%w (to retry without duplicates, repeat with --request-id %s)", err, requestID)
			}
			return printerFrom(cfg).ResultTable(map[string]any{"request_id": requestID, "links": created}, linkHeader, linkRows(created))
		},
	}
	flags.register(cmd)
	cmd.Flags().StringVar(&domain, "domain", "", "active link domain; defaults to the Workspace default")
	cmd.Flags().StringVar(&slug, "slug", "", "custom ending on your own domain; generated when omitted")
	cmd.Flags().StringVar(&file, "file", "", "JSON array of links, or - for stdin")
	cmd.Flags().StringVar(&requestID, "request-id", "", "stable ID for these exact links, for safe retries")
	return cmd
}

func linksToCreate(cmd *cobra.Command, args []string, file string, link api.LinkInput, flags *linkFlags) ([]api.LinkInput, error) {
	if (file == "") == (len(args) == 0) {
		return nil, fmt.Errorf("pass one destination or --file")
	}
	if file == "" {
		link.Destination = args[0]
		if err := flags.apply(cmd, &link); err != nil {
			return nil, err
		}
		return []api.LinkInput{link}, nil
	}
	for _, name := range []string{"domain", "slug", "title", "campaign", "tag", "expires-at", "next-destination", "switch-at", "target"} {
		if cmd.Flags().Changed(name) {
			return nil, fmt.Errorf("--%s cannot be combined with --file; set it on each link in the file", name)
		}
	}
	data, err := readFileOrStdin(cmd, file)
	if err != nil {
		return nil, err
	}
	var links []api.LinkInput
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&links); err != nil {
		return nil, fmt.Errorf("read links: expected a JSON array of links: %w", err)
	}
	if len(links) < 1 || len(links) > 100 {
		return nil, fmt.Errorf("a batch needs 1 to 100 links")
	}
	return links, nil
}

func readFileOrStdin(cmd *cobra.Command, path string) ([]byte, error) {
	if path == "-" {
		return io.ReadAll(cmd.InOrStdin())
	}
	return os.ReadFile(path)
}

func newLinkUpdateCmd() *cobra.Command {
	var flags linkFlags
	var destination, status string
	cmd := &cobra.Command{
		Use: "update <link-id>", Short: "Change, pause, archive or resume a tracked link", Args: cobra.ExactArgs(1),
		Long: "Change only the fields you pass. Pass an empty value to clear one. A link used by a reviewed or published post keeps its destinations. Its domain and ending never change.",
		RunE: func(cmd *cobra.Command, args []string) error {
			if !anyChanged(cmd, "destination", "status", "title", "campaign", "tag", "expires-at", "next-destination", "switch-at", "target") {
				return fmt.Errorf("pass at least one field to change")
			}
			cfg, client, workspace, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			link, err := findLink(cmd.Context(), client, workspace, args[0])
			if err != nil {
				return err
			}
			update := api.LinkUpdate{Revision: link.Revision, Status: link.Status, LinkInput: api.LinkInput{
				Destination: link.Destination, Title: link.Title, Campaign: link.Campaign, Tags: link.Tags, ExpiresAt: link.ExpiresAt,
				NextDestination: link.NextDestination, SwitchAt: link.SwitchAt, Targets: link.Targets,
			}}
			if cmd.Flags().Changed("destination") {
				update.Destination = destination
			}
			if cmd.Flags().Changed("status") {
				update.Status = status
			}
			if err := flags.apply(cmd, &update.LinkInput); err != nil {
				return err
			}
			saved, err := client.UpdateLink(cmd.Context(), workspace, link.ID, update)
			if err != nil {
				return err
			}
			return printerFrom(cfg).ResultTable(saved, linkHeader, linkRows([]api.Link{*saved}))
		},
	}
	flags.register(cmd)
	cmd.Flags().StringVar(&destination, "destination", "", "new destination URL")
	cmd.Flags().StringVar(&status, "status", "", "active, paused or archived")
	return cmd
}

func anyChanged(cmd *cobra.Command, names ...string) bool {
	for _, name := range names {
		if cmd.Flags().Changed(name) {
			return true
		}
	}
	return false
}

// findLink reads the current link from its report, the one read by link ID.
func findLink(ctx context.Context, client *api.Client, workspace, id string) (*api.Link, error) {
	var report struct {
		Links []api.Link `json:"links"`
	}
	if err := client.LinkReport(ctx, workspace, id, "", 7, &report); err != nil {
		return nil, err
	}
	for _, link := range report.Links {
		if link.ID == id {
			return &link, nil
		}
	}
	return nil, fmt.Errorf("link %s not found", id)
}

func newLinkQRCmd() *cobra.Command {
	var format, path string
	cmd := &cobra.Command{Use: "qr <link-id>", Short: "Save a QR code for a tracked link", Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		if format != "png" && format != "svg" {
			return fmt.Errorf("--format must be png or svg")
		}
		cfg, client, workspace, err := workspaceRuntime(cmd)
		if err != nil {
			return err
		}
		if path == "" && !cfg.AsJSON {
			return fmt.Errorf("--output is required, or pass --json for a data URL")
		}
		dataURL, err := client.LinkQR(cmd.Context(), workspace, args[0], format)
		if err != nil {
			return err
		}
		result := map[string]string{"link_id": args[0], "format": format}
		if path == "" {
			result["data_url"] = dataURL
			return printerFrom(cfg).PrintJSON(result)
		}
		_, encoded, found := strings.Cut(dataURL, ";base64,")
		image, err := base64.StdEncoding.DecodeString(encoded)
		if !found || err != nil {
			return fmt.Errorf("the server returned an unreadable QR code")
		}
		if err := os.WriteFile(path, image, 0o600); err != nil {
			return err
		}
		result["path"] = path
		return printerFrom(cfg).Resultf(result, "Saved %s", path)
	}}
	cmd.Flags().StringVar(&format, "format", "png", "png or svg")
	cmd.Flags().StringVarP(&path, "output", "o", "", "file to write")
	return cmd
}

func newLinkReportCmd() *cobra.Command {
	var linkID, postID string
	var days int
	cmd := &cobra.Command{
		Use: "report", Short: "Read clicks for the Workspace, a link or a post", Args: cobra.NoArgs,
		Long: "Read stored clicks for the Workspace, one link or one post. Breakdowns cover at most 30 days; longer ranges return daily totals. Pass --json for daily clicks, placements and network results.",
		RunE: func(cmd *cobra.Command, _ []string) error {
			if linkID != "" && postID != "" {
				return fmt.Errorf("choose --link-id or --post-id, not both")
			}
			if days != 7 && days != 30 && days != 90 && days != 365 {
				return fmt.Errorf("--days must be 7, 30, 90 or 365")
			}
			cfg, client, workspace, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			var raw json.RawMessage
			if err := client.LinkReport(cmd.Context(), workspace, linkID, postID, days, &raw); err != nil {
				return err
			}
			var report struct {
				Clicks     int64               `json:"clicks"`
				Partial    bool                `json:"partial"`
				Breakdowns []api.LinkBreakdown `json:"breakdowns"`
			}
			if err := json.Unmarshal(raw, &report); err != nil {
				return fmt.Errorf("decode report: %w", err)
			}
			rows := [][]string{{"total", fmt.Sprintf("%d days", days), strconv.FormatInt(report.Clicks, 10)}}
			for _, row := range report.Breakdowns {
				rows = append(rows, []string{row.Dimension, emptyDash(row.Label), strconv.FormatInt(row.Clicks, 10)})
			}
			printer := printerFrom(cfg)
			if err := printer.ResultTable(raw, []string{"GROUP", "VALUE", "CLICKS"}, rows); err != nil {
				return err
			}
			if report.Partial && !cfg.AsJSON {
				printer.Printf("Partial: some clicks in this period were not counted.")
			}
			return nil
		},
	}
	cmd.Flags().StringVar(&linkID, "link-id", "", "only this link")
	cmd.Flags().StringVar(&postID, "post-id", "", "only links used by this post")
	cmd.Flags().IntVar(&days, "days", 30, "7, 30, 90 or 365")
	return cmd
}

func newLinkDomainCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "domain", Short: "Manage branded link domains; changes need Workspace admin access"}
	list := &cobra.Command{Use: "list", Short: "List link domains and the CNAME target", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		cfg, client, workspace, err := workspaceRuntime(cmd)
		if err != nil {
			return err
		}
		library, err := client.ListLinks(cmd.Context(), workspace, "", 1, 0)
		if err != nil {
			return err
		}
		rows := make([][]string, len(library.Domains))
		for i, domain := range library.Domains {
			rows[i] = []string{domain.Hostname, domain.Status, yesNo(domain.Hostname == library.DefaultDomain), emptyDash(domain.Challenge)}
		}
		return printerFrom(cfg).ResultTable(map[string]any{"domains": library.Domains, "default_domain": library.DefaultDomain, "cname": library.CNAME}, []string{"HOSTNAME", "STATUS", "DEFAULT", "TXT CHALLENGE"}, rows)
	}}
	cmd.AddCommand(list,
		newLinkDomainActionCmd("add", "Claim a domain and get its TXT challenge"),
		newLinkDomainActionCmd("verify", "Check the TXT, CNAME and HTTPS setup"),
		newLinkDomainActionCmd("default", "Use this domain for new links"),
		newLinkDomainActionCmd("disable", "Stop every link on this domain at once"),
	)
	return cmd
}

func newLinkDomainActionCmd(action, short string) *cobra.Command {
	return &cobra.Command{Use: action + " <hostname>", Short: short, Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		cfg, client, workspace, err := workspaceRuntime(cmd)
		if err != nil {
			return err
		}
		printer := printerFrom(cfg)
		if action == "disable" {
			ok, err := confirmMutation(cfg, fmt.Sprintf("Disable %s and stop all of its links?", args[0]))
			if err != nil {
				return err
			}
			if !ok {
				printer.Printf("Canceled.")
				return nil
			}
		}
		domain, err := client.ManageLinkDomain(cmd.Context(), workspace, action, args[0])
		if err != nil {
			return err
		}
		if action == "add" && domain.Challenge != "" {
			return printer.Resultf(domain, "%s is %s.\nAdd TXT _openpost.%s with value %s, point its CNAME at the target from `openpost link domain list --json`, then run `openpost link domain verify %s`.", domain.Hostname, domain.Status, domain.Hostname, domain.Challenge, domain.Hostname)
		}
		return printer.Resultf(domain, "%s is %s.", domain.Hostname, domain.Status)
	}}
}
