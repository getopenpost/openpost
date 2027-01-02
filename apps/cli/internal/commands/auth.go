package commands

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/auth"
	"github.com/openpost/cli/internal/config"
)

func newAuthCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "auth",
		Short: "Authenticate with an OpenPost instance",
	}
	cmd.AddCommand(newAuthLoginCmd())
	cmd.AddCommand(newAuthStatusCmd())
	cmd.AddCommand(newAuthLogoutCmd())
	return cmd
}

func newAuthLoginCmd() *cobra.Command {
	var device bool
	var withToken bool
	var noBrowser bool
	var insecureStorage bool

	cmd := &cobra.Command{
		Use:   "login <instance>",
		Short: "Log in to an OpenPost instance",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			p := printerFrom(cfg)
			instance := normalizeInstanceURL(args[0])
			if instance == "" {
				return fmt.Errorf("instance URL is required")
			}

			var token string
			var expiresAt time.Time
			if withToken {
				token, err = readTokenFromStdin(cmd.InOrStdin())
			} else {
				token, expiresAt, err = runDeviceLogin(cmd.Context(), instance, !noBrowser && !device, cmd.ErrOrStderr())
			}
			if err != nil {
				return err
			}

			store := auth.NewStore(cfg)
			if insecureStorage {
				store = auth.NewInsecureStore(cfg.CredentialPath)
			}
			if err := store.Set(cfg.ProfileName, token); err != nil {
				return fmt.Errorf("store token: %w", err)
			}
			if err := updateProfile(cfg.ProfileName, func(prof *config.Profile) {
				prof.Instance = instance
			}); err != nil {
				return err
			}
			return p.Resultf(map[string]any{
				"profile":    cfg.ProfileName,
				"instance":   instance,
				"expires_at": expiresAt,
			}, "Logged in to %s as profile %q.", instance, cfg.ProfileName)
		},
	}
	cmd.Flags().BoolVar(&device, "device", false, "print the device code and poll without opening a browser")
	cmd.Flags().BoolVar(&withToken, "with-token", false, "read a raw API token from stdin")
	cmd.Flags().BoolVar(&noBrowser, "no-browser", false, "skip automatically opening the browser")
	cmd.Flags().BoolVar(&insecureStorage, "insecure-storage", false, "store the token in credentials.json instead of the OS keyring")
	return cmd
}

func newAuthStatusCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show authentication status for the active profile",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			p := printerFrom(cfg)
			storeName, hasToken := auth.HasToken(cfg)
			if cfg.Token != "" {
				storeName = "flag/env"
				hasToken = true
			}
			status := map[string]any{
				"profile":    cfg.ProfileName,
				"instance":   cfg.Instance,
				"token":      hasToken,
				"store":      storeName,
				"last_used":  nil,
				"expires_at": nil,
			}
			return p.ResultTable(status, []string{"PROFILE", "INSTANCE", "TOKEN", "STORE", "LAST USED", "EXPIRES"}, [][]string{{
				cfg.ProfileName,
				emptyDash(cfg.Instance),
				yesNo(hasToken),
				emptyDash(storeName),
				"-",
				"-",
			}})
		},
	}
}

func newAuthLogoutCmd() *cobra.Command {
	var revoke bool
	cmd := &cobra.Command{
		Use:   "logout",
		Short: "Log the active profile out",
		Long: `Delete the active profile's stored token from this computer.

The token keeps working until it expires. Use --revoke to end it as well.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			message := "Logged out profile %q."
			if revoke {
				if err := revokeStoredToken(cmd.Context(), cfg); err != nil {
					return err
				}
				message = "Logged out profile %q and ended its token."
			} else if _, stored := auth.HasToken(cfg); stored {
				message = "Logged out profile %q. Its token works until it expires, or until you end it in Settings → You → Developer access."
			}
			keyringErr := auth.NewKeyringStore().Delete(cfg.ProfileName)
			fileErr := auth.NewInsecureStore(cfg.CredentialPath).Delete(cfg.ProfileName)
			if err := errors.Join(keyringErr, fileErr); err != nil {
				return err
			}
			return printerFrom(cfg).Resultf(map[string]any{
				"profile": cfg.ProfileName, "status": "logged_out", "token_revoked": revoke,
			}, message, cfg.ProfileName)
		},
	}
	cmd.Flags().BoolVar(&revoke, "revoke", false, "end the token on the server first")
	return cmd
}

// revokeStoredToken ends the profile's own token, never one given for a single
// command with a flag or the environment.
func revokeStoredToken(ctx context.Context, cfg *config.Runtime) error {
	token, err := auth.NewStore(cfg).Get(cfg.ProfileName)
	if err != nil {
		return err
	}
	ended, err := api.New(cfg.Profile.Instance, token).Logout(ctx)
	var refused *api.Error
	switch {
	case errors.As(err, &refused) && refused.StatusCode == http.StatusUnauthorized:
		return nil
	case err != nil:
		return fmt.Errorf("end the token: %w", err)
	case ended != "api_token":
		return errors.New("this server is too old to end the token from here: end it in Settings → You → Developer access, then run `openpost auth logout`")
	}
	return nil
}

func readTokenFromStdin(in io.Reader) (string, error) {
	scanner := bufio.NewScanner(in)
	if !scanner.Scan() {
		if err := scanner.Err(); err != nil {
			return "", err
		}
		return "", fmt.Errorf("no token provided on stdin")
	}
	token := strings.TrimSpace(scanner.Text())
	if token == "" {
		return "", fmt.Errorf("no token provided on stdin")
	}
	return token, nil
}

func runDeviceLogin(ctx context.Context, instance string, open bool, prompt io.Writer) (string, time.Time, error) {
	client := api.New(instance, "")
	start, err := client.StartCLIAuth(ctx, api.CLIAuthStartInput{
		ClientName:      "openpost CLI",
		ClientVersion:   api.Version(),
		ClientOS:        config.Platform(),
		RequestedScopes: "cli:full",
	})
	if err != nil {
		return "", time.Time{}, err
	}
	fmt.Fprintf(prompt, "Open %s and confirm code %s.\n", start.VerificationURL, start.UserCode)
	if open {
		_ = openURL(ctx, start.VerificationURL)
	}
	interval := time.Duration(start.Interval) * time.Second
	if interval <= 0 {
		interval = 5 * time.Second
	}
	deadline := time.Now().Add(time.Duration(start.ExpiresIn) * time.Second)
	for {
		if !deadline.IsZero() && time.Now().After(deadline) {
			return "", time.Time{}, fmt.Errorf("device authorization expired")
		}
		select {
		case <-ctx.Done():
			return "", time.Time{}, ctx.Err()
		case <-time.After(interval):
		}
		poll, err := client.PollCLIAuth(ctx, start.DeviceCode)
		if err != nil {
			return "", time.Time{}, err
		}
		switch poll.Status {
		case "approved":
			if poll.Token == "" {
				return "", time.Time{}, fmt.Errorf("server approved login without returning a token")
			}
			return poll.Token, poll.ExpiresAt, nil
		case "authorization_pending":
			continue
		case "access_denied":
			return "", time.Time{}, fmt.Errorf("device authorization denied")
		case "expired_token":
			return "", time.Time{}, fmt.Errorf("device authorization expired")
		default:
			return "", time.Time{}, fmt.Errorf("unexpected device authorization status %q", poll.Status)
		}
	}
}

func openURL(ctx context.Context, rawURL string) error {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return fmt.Errorf("browser URL must be an HTTP or HTTPS address")
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "open", rawURL)
	case "windows":
		cmd = exec.CommandContext(ctx, "rundll32", "url.dll,FileProtocolHandler", rawURL)
	default:
		cmd = exec.CommandContext(ctx, "xdg-open", rawURL)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
