//go:build !dev

package main

import (
	"embed"
	"io/fs"
	"log"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/uptrace/bun"
)

//go:embed all:public
var embeddedWeb embed.FS

func listenAddress(port string) string { return ":" + port }

func RegisterSpaRoutes(e *echo.Echo, db *bun.DB, publicURL string, managedEdition, publicProfilesEnabled bool, recent *recentPages) {
	webFS, err := fs.Sub(embeddedWeb, "public")
	if err != nil {
		panic(err)
	}
	recent.keepInBackground(webFS)
	registerSpaRoutesFromFS(e, webFS, db, publicURL, managedEdition, publicProfilesEnabled, recent.files())
}

// keepInBackground never delays or fails a start: without the copy, a page from
// an older version reloads once, as it would with no directory configured.
func (p *recentPages) keepInBackground(webFS fs.FS) {
	if p == nil {
		return
	}
	go func() {
		if err := p.keep(webFS, time.Now()); err != nil {
			log.Printf("Recent page files were not kept: %v", err)
		}
	}()
}
