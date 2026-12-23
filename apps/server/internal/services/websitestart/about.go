package websitestart

import (
	"context"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/PuerkitoBio/goquery"
)

const (
	aboutTimeout       = 6 * time.Second
	maxAboutLines      = 40
	maxAboutCharacters = 4_000
	maxAboutDepth      = 3
	maxAboutName       = 40
)

// aboutNames are how sites in OpenPost's languages call the page that says who
// is behind them, as an address and as a link.
var aboutNames = []string{
	"about", "about us", "about me", "our story", "my story", "who we are",
	"sobre", "sobre nos", "sobre nós", "sobre mim", "quem somos", "sobre nosotros", "sobre mi", "sobre mí", "quienes somos", "quiénes somos", "acerca de",
	"uber uns", "über uns", "ueber uns", "uber mich", "über mich", "ueber mich", "a propos", "à propos", "qui sommes nous", "chi siamo", "chi sono",
	"o nas", "o mnie", "o nás", "o mne", "hakkimizda", "hakkımızda", "hakkimda", "hakkımda", "о нас", "обо мне", "о компании",
	"关于", "关于我们", "關於我們", "会社概要", "私たちについて", "회사 소개", "소개", "من نحن",
}

// aboutAddress returns the page this site links to about itself, or nothing.
func aboutAddress(document *goquery.Document, pageURL *url.URL) string {
	found := ""
	document.Find("a[href]").EachWithBreak(func(_ int, link *goquery.Selection) bool {
		href, _ := link.Attr("href")
		target, err := url.Parse(resolveReference(pageURL, href))
		if err != nil || target.Host != pageURL.Host || strings.Trim(target.Path, "/") == strings.Trim(pageURL.Path, "/") {
			return true
		}
		target.Fragment, target.RawQuery = "", ""
		segments := strings.Split(strings.Trim(target.Path, "/"), "/")
		name := strings.TrimSuffix(path.Base(target.Path), path.Ext(target.Path))
		if len(segments) <= maxAboutDepth && (aboutName(name) || aboutName(inline(link.Text(), maxAboutName))) {
			found = target.String()
		}
		return found == ""
	})
	return found
}

func aboutName(value string) bool {
	value = strings.ToLower(strings.Join(strings.FieldsFunc(value, func(r rune) bool { return r == '-' || r == '_' || r == ' ' }), " "))
	return slices.Contains(aboutNames, value)
}

// withAbout adds what the site says about itself on its own page. The front
// page sells. The other one usually holds the story worth posting. A site
// without one, or one that is slow, is read from its front page alone.
func (service *Service) withAbout(ctx context.Context, site page, document *goquery.Document, pageURL *url.URL) page {
	address := aboutAddress(document, pageURL)
	if address == "" {
		return site
	}
	ctx, cancel := context.WithTimeout(ctx, aboutTimeout)
	defer cancel()
	resource, about, err := service.openPage(ctx, address)
	if err != nil || resource.URL.Host != pageURL.Host {
		return site
	}
	known := map[string]bool{}
	for _, item := range site.lines {
		known[item.text] = true
	}
	lines, characters := slices.Clone(site.lines), 0
	for _, item := range visibleLines(about) {
		if known[item.text] {
			continue
		}
		characters += utf8.RuneCountInString(item.text)
		if characters > maxAboutCharacters || len(lines)-len(site.lines) == maxAboutLines {
			break
		}
		lines = append(lines, item)
		site.words += len(strings.Fields(item.text))
	}
	site.lines = lines
	return site
}
