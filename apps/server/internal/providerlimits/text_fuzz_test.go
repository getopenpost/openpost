package providerlimits

import (
	"strings"
	"testing"
	"unicode/utf16"
	"unicode/utf8"
)

func FuzzProviderLimitsTextLength(f *testing.F) {
	providers := []string{"x", "bluesky", "mastodon", "youtube", "threads", "tiktok", "linkedin", "discord", "slack", "instagram"}
	seeds := []string{
		"",
		"Hello world",
		"  leading and trailing  ",
		"Check https://example.com/a/b/c?x=1&y=2 now!",
		"Hi @alice@social.example and https://openpo.st/docs",
		"🚀 👨‍👩‍👧‍👦 🇺🇸 1️⃣ 👋🏽",
		"e\u0301 vs \u00e9",
		"مرحبا بالعالم",
		"日本語のテスト文字列",
		"\u0085\ufeff\u200d\ufe0f",
		string([]byte{0xff, 0xfe, 'a', 'b'}),
	}
	for _, p := range providers {
		for _, s := range seeds[:4] {
			f.Add(p, s)
		}
	}
	for _, s := range seeds[4:] {
		f.Add("x", s)
		f.Add("threads", s)
		f.Add("mastodon", s)
		f.Add("tiktok", s)
	}

	f.Fuzz(func(t *testing.T, provider, text string) {
		n := TextLength(provider, text)
		if n < 0 {
			t.Fatalf("TextLength(%q, %q) = %d (< 0)", provider, text, n)
		}
		if text == "" && n != 0 {
			t.Fatalf("TextLength(%q, \"\") = %d (want 0)", provider, n)
		}
		// Whitespace-only input must have length 0 for providers that trim.
		normProvider := strings.ToLower(strings.TrimSpace(provider))
		if strings.TrimSpace(text) == "" && (normProvider == "youtube" || normProvider == "tiktok") && n != 0 {
			t.Fatalf("TextLength(%q, whitespace) = %d (want 0)", provider, n)
		}
		// Ensure all documented providers are non-panicking and non-negative on any input.
		for _, known := range providers {
			if kn := TextLength(known, text); kn < 0 {
				t.Fatalf("TextLength(%q, %q) = %d (< 0)", known, text, kn)
			}
		}
	})
}

func FuzzTruncateUTF16(f *testing.F) {
	f.Add("", 0)
	f.Add("", 10)
	f.Add("Hello world", -5)
	f.Add("Hello world", 0)
	f.Add("Hello world", 5)
	f.Add("Hello world", 100)
	f.Add("🚀🔥✨", 1)
	f.Add("🚀🔥✨", 2)
	f.Add("🚀🔥✨", 3)
	f.Add("🚀🔥✨", 4)
	f.Add("a🚀b👨‍👩‍👧‍👦c", 3)
	f.Add("a🚀b👨‍👩‍👧‍👦c", 5)
	f.Add("مرحبا بالعالم", 7)
	f.Add("日本語テスト", 4)
	f.Add(string([]byte{0xff, 'a', 0xfe, 'b'}), 2)

	runeUTF16Units := func(r rune) int {
		n := utf16.RuneLen(r)
		if n < 0 {
			return 1
		}
		return n
	}

	f.Fuzz(func(t *testing.T, value string, limit int) {
		out := TruncateUTF16(value, limit)
		if limit <= 0 {
			if out != "" {
				t.Fatalf("TruncateUTF16(%q, %d) = %q, want empty", value, limit, out)
			}
			return
		}
		if !strings.HasPrefix(value, out) {
			t.Fatalf("TruncateUTF16(%q, %d) = %q is not a prefix", value, limit, out)
		}
		outUnits := UTF16Length(out)
		if outUnits > limit {
			t.Fatalf("UTF16Length(TruncateUTF16(%q, %d)) = %d > %d", value, limit, outUnits, limit)
		}
		// Idempotence.
		if TruncateUTF16(out, limit) != out {
			t.Fatalf("TruncateUTF16 not idempotent on %q limit=%d", value, limit)
		}
		if !utf8.ValidString(value) {
			return
		}
		if !utf8.ValidString(out) {
			t.Fatalf("TruncateUTF16 produced invalid UTF-8 from valid input %q", value)
		}
		// Identity when value already fits.
		if UTF16Length(value) <= limit && out != value {
			t.Fatalf("TruncateUTF16 truncated string that fits: len=%d limit=%d", UTF16Length(value), limit)
		}
		// Maximality: adding the next rune must exceed limit.
		if len(out) < len(value) {
			nextRune, _ := utf8.DecodeRuneInString(value[len(out):])
			if outUnits+runeUTF16Units(nextRune) <= limit {
				t.Fatalf("TruncateUTF16(%q, %d) = %q is not maximal: next rune %U (%d units) still fits",
					value, limit, out, nextRune, runeUTF16Units(nextRune))
			}
		}
	})
}
