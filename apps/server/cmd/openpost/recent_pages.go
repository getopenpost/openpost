package main

import (
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

const (
	pageCodeRoot = "_app/immutable"
	// recentPagesAge is how long a page opened before an update can still load
	// the rest of itself. Older pages reload once instead.
	recentPagesAge = 7 * 24 * time.Hour
)

// recentPages keeps the scripts and styles of the versions that ran here
// lately. Their names carry a content hash, so files from several versions sit
// side by side. Without them an update removes the code an open page has yet to
// ask for, and whoever is halfway through signing up or paying gets stuck.
type recentPages struct {
	dir string
}

func newRecentPages(dir string) *recentPages {
	if dir = strings.TrimSpace(dir); dir == "" {
		return nil
	}
	return &recentPages{dir: dir}
}

// files is nil when no directory is configured.
func (p *recentPages) files() fs.FS {
	if p == nil {
		return nil
	}
	return os.DirFS(p.dir)
}

// keep stores this version's page code for the versions after it, then drops
// what no version has used for recentPagesAge.
func (p *recentPages) keep(webFS fs.FS, now time.Time) error {
	if p == nil {
		return nil
	}
	err := fs.WalkDir(webFS, pageCodeRoot, func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !isPageCode(name) {
			return err
		}
		return p.keepFile(webFS, name, now)
	})
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("keep page files: %w", err)
	}
	return p.prune(now.Add(-recentPagesAge))
}

func (p *recentPages) keepFile(webFS fs.FS, name string, now time.Time) error {
	target := filepath.Join(p.dir, filepath.FromSlash(name))
	if err := os.Chtimes(target, now, now); err == nil {
		return nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	data, err := fs.ReadFile(webFS, name)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o750); err != nil {
		return err
	}
	// A rename keeps a half-written script from ever being served.
	partial := target + ".partial"
	if err := os.WriteFile(partial, data, 0o600); err != nil {
		return err
	}
	if err := os.Chtimes(partial, now, now); err != nil {
		return err
	}
	return os.Rename(partial, target)
}

func (p *recentPages) prune(before time.Time) error {
	root := filepath.Join(p.dir, filepath.FromSlash(pageCodeRoot))
	return filepath.WalkDir(root, func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.ModTime().Before(before) {
			return os.Remove(name)
		}
		return nil
	})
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

func isPageCode(name string) bool {
	if !strings.HasPrefix(name, pageCodeRoot+"/") {
		return false
	}
	switch path.Ext(name) {
	case ".js", ".mjs", ".css":
		return true
	default:
		return false
	}
}
