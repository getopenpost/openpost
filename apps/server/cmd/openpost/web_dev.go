//go:build dev

package main

import (
	"os"
	"strings"

	"github.com/labstack/echo/v4"
	"github.com/uptrace/bun"
)

func RegisterSpaRoutes(e *echo.Echo, db *bun.DB, publicURL string, managedEdition, publicProfilesEnabled bool, recent *recentPages) {
	if os.Getenv("OPENPOST_DEV_API_ONLY") == "1" {
		return // Vite serves the frontend and proxies API requests.
	}
	webPath := strings.TrimSpace(os.Getenv("OPENPOST_WEB_PATH"))
	if webPath == "" {
		webPath = "cmd/openpost/public"
	}
	registerSpaRoutesFromFS(e, os.DirFS(webPath), db, publicURL, managedEdition, publicProfilesEnabled, recent.files())
}

func listenAddress(port string) string {
	if os.Getenv("OPENPOST_DEV_API_ONLY") == "1" {
		return "127.0.0.1:" + port
	}
	return ":" + port
}
