package platform

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestExternalPostURLMatchesAllSupportedNetworks(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		network string
		item    NativePostItem
		accept  []string
		reject  []string
	}{
		{
			name:    "youtube",
			network: "youtube",
			item: NativePostItem{
				ProviderPostID: "dQw4w9WgXcQ",
				ExternalURL:    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
			},
			accept: []string{
				"https://www.youtube.com/watch?v=dQw4w9WgXcQ",
				"https://youtube.com/watch?v=dQw4w9WgXcQ&si=track123&t=42s&utm_source=share",
				"https://m.youtube.com/watch?feature=youtu.be&v=dQw4w9WgXcQ#top",
				"https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD123",
				"https://youtu.be/dQw4w9WgXcQ?si=sharetoken",
				"https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share",
				"https://www.youtube.com/live/dQw4w9WgXcQ?si=live",
				"https://www.youtube.com/embed/dQw4w9WgXcQ",
				"https://WWW.YOUTUBE.COM:443/watch?v=dQw4w9WgXcQ",
			},
			reject: []string{
				"https://www.youtube.com/watch?v=otherVideo1",
				"https://www.youtube.com/watch?v=dQw4w9WgXcQ&v=otherVideo1",
				"https://www.youtube.com/watch?si=track123",
				"https://www.youtube.com/shorts/dqw4w9wgxcq",
				"https://youtu.be/dQw4w9WgXcQ/extra",
				"https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ",
				"https://evil-youtube.com/watch?v=dQw4w9WgXcQ",
				"https://youtu.be.evil.test/dQw4w9WgXcQ",
				"https://youtube.com@evil.test/watch?v=dQw4w9WgXcQ",
				"https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
				"http://www.youtube.com/watch?v=dQw4w9WgXcQ",
				"https://www.youtube.com/shorts/../watch?v=dQw4w9WgXcQ",
			},
		},
		{
			name:    "tiktok",
			network: "tiktok",
			item: NativePostItem{
				ProviderPostID:  "7412345678901234567",
				IdentityAliases: []string{"7412345678901234567"},
				ExternalURL:     "https://www.tiktok.com/@founder/video/7412345678901234567?utm_campaign=client_share",
			},
			accept: []string{
				"https://www.tiktok.com/@founder/video/7412345678901234567",
				"https://tiktok.com/@founder/video/7412345678901234567?is_from_webapp=1&sender_device=pc",
				"https://www.tiktok.com/@founder/photo/7412345678901234567?_r=1",
				"https://m.tiktok.com/v/7412345678901234567.html?_t=abc",
				"https://www.tiktok.com/embed/v2/7412345678901234567",
			},
			reject: []string{
				"https://www.tiktok.com/@founder/video/7412345678901234568",
				"https://www.tiktok.com/@/video/7412345678901234567",
				"https://vm.tiktok.com/ZM8abc123/",
				"https://vt.tiktok.com/ZS8abc123/",
				"https://www.tiktok.com/t/ZT8abc123/",
				"https://tiktok.com.evil.test/@founder/video/7412345678901234567",
				"https://faketiktok.com/@founder/video/7412345678901234567",
				"http://www.tiktok.com/@founder/video/7412345678901234567",
			},
		},
		{
			name:    "tiktok verified shortlink only matches exact shortlink",
			network: "tiktok",
			item: NativePostItem{
				ProviderPostID: "7412345678901234567",
				ExternalURL:    "https://vm.tiktok.com/ZM8exact/",
			},
			accept: []string{
				"https://vm.tiktok.com/ZM8exact/?utm_source=copy",
			},
			reject: []string{
				"https://vm.tiktok.com/ZM8other/",
				"https://vt.tiktok.com/ZM8exact/",
			},
		},
		{
			name:    "tiktok verified path shortlink only matches exact shortlink",
			network: "tiktok",
			item: NativePostItem{
				ProviderPostID: "7412345678901234567",
				ExternalURL:    "https://www.tiktok.com/t/ZT8exact/",
			},
			accept: []string{
				"https://www.tiktok.com/t/ZT8exact/?_r=1",
				"https://tiktok.com/t/ZT8exact/",
			},
			reject: []string{
				"https://www.tiktok.com/t/ZT8other/",
				"https://vm.tiktok.com/ZT8exact/",
			},
		},
		{
			name:    "instagram",
			network: "instagram",
			item: NativePostItem{
				ProviderPostID: "17895695668004550",
				ExternalURL:    "https://www.instagram.com/p/C9AbCdEf123/",
			},
			accept: []string{
				"https://www.instagram.com/p/C9AbCdEf123/",
				"https://instagram.com/p/C9AbCdEf123?igsh=xyz123&utm_source=ig_web_copy_link",
				"https://www.instagram.com/reel/C9AbCdEf123/",
				"https://www.instagram.com/reels/C9AbCdEf123/?img_index=2",
				"https://www.instagram.com/tv/C9AbCdEf123/",
				"https://www.instagram.com/mybrand/p/C9AbCdEf123/",
				"https://m.instagram.com/mybrand/reel/C9AbCdEf123/",
			},
			reject: []string{
				"https://www.instagram.com/p/c9abcdef123/",
				"https://www.instagram.com/p/C9AbCdEf123/c/18000001/",
				"https://www.instagram.com/stories/mybrand/17895695668004550/",
				"https://instagram.com.evil.test/p/C9AbCdEf123/",
				"https://l.instagram.com/?u=https%3A%2F%2Fwww.instagram.com%2Fp%2FC9AbCdEf123%2F",
				"https://notinstagram.com/p/C9AbCdEf123/",
			},
		},
		{
			name:    "threads across threads.net and threads.com",
			network: "threads",
			item: NativePostItem{
				ProviderPostID: "18001234567890",
				ExternalURL:    "https://www.threads.net/@founder/post/C9ThreadCode",
			},
			accept: []string{
				"https://www.threads.net/@founder/post/C9ThreadCode?xmt=AQGz123&slof=1",
				"https://www.threads.com/@founder/post/C9ThreadCode/",
				"https://threads.com/@FOUNDER/post/C9ThreadCode",
				"https://www.threads.net/t/C9ThreadCode",
				"https://threads.com/t/C9ThreadCode?utm_source=share",
			},
			reject: []string{
				"https://www.threads.com/@impostor/post/C9ThreadCode",
				"https://www.threads.com/@founder/post/c9threadcode",
				"https://www.threads.net/@founder/post/C9ThreadCode/media",
				"https://threads.net.evil.test/@founder/post/C9ThreadCode",
				"https://threads.com.evil.test/@founder/post/C9ThreadCode",
			},
		},
		{
			name:    "facebook page post with attachments and identity params",
			network: "facebook",
			item: NativePostItem{
				ProviderPostID:  "42001_987654321",
				IdentityAliases: []string{"111222333", "444555666"},
				ExternalURL:     "https://www.facebook.com/mybrand/posts/pfbid02AbCdEf",
			},
			accept: []string{
				"https://www.facebook.com/mybrand/posts/pfbid02AbCdEf?fbclid=track&__cft__[0]=abc",
				"https://m.facebook.com/mybrand/posts/pfbid02AbCdEf/",
				"https://web.facebook.com/permalink.php?story_fbid=pfbid02AbCdEf&id=42001&mibextid=xyz",
				"https://m.facebook.com/story.php?story_fbid=987654321&id=42001&utm_source=share",
				"https://www.facebook.com/42001/posts/987654321",
				"https://www.facebook.com/42001_987654321",
				"https://www.facebook.com/pages/My-Brand/42001/posts/987654321",
				"https://www.facebook.com/photo/?fbid=111222333&set=a.555&fbclid=xyz",
				"https://www.facebook.com/photo.php?fbid=111222333",
				"https://www.facebook.com/watch/?v=444555666&utm_medium=social",
				"https://www.facebook.com/reel/444555666/",
				"https://www.facebook.com/42001/videos/444555666/",
				"https://www.facebook.com/mybrand/videos/launch-demo/444555666/",
			},
			reject: []string{
				"https://www.facebook.com/99999/posts/987654321",
				"https://www.facebook.com/permalink.php?story_fbid=987654321&id=99999",
				"https://www.facebook.com/permalink.php?story_fbid=987654321",
				"https://www.facebook.com/permalink.php?story_fbid=987654321&story_fbid=000&id=42001",
				"https://www.facebook.com/otherbrand/posts/pfbid02AbCdEf",
				"https://www.facebook.com/photo/?fbid=999888777",
				"https://www.facebook.com/photo.php?fbid=111222333&id=99999",
				"https://www.facebook.com/watch/?v=444555666&id=99999",
				"https://www.facebook.com/99999/videos/444555666/",
				"https://fb.watch/abc123/",
				"https://facebook.com.evil.test/42001/posts/987654321",
				"https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.facebook.com%2F42001%2Fposts%2F987654321",
			},
		},
		{
			name:    "linkedin organization share and ugcPost",
			network: "linkedin",
			item: NativePostItem{
				ProviderPostID: "urn:li:share:7123456789012345678",
				ExternalURL:    "https://www.linkedin.com/feed/update/urn:li:share:7123456789012345678",
			},
			accept: []string{
				"https://www.linkedin.com/feed/update/urn:li:share:7123456789012345678/",
				"https://linkedin.com/feed/update/urn%3Ali%3Ashare%3A7123456789012345678/?utm_source=share&rcm=ACoAA",
				"https://uk.linkedin.com/feed/update/urn:li:share:7123456789012345678",
				"https://www.linkedin.com/embed/feed/update/urn:li:share:7123456789012345678",
				"https://www.linkedin.com/posts/acme-inc_launch-update-share-7123456789012345678-AbCd?utm_source=share",
				"https://www.linkedin.com/posts/acme-inc_share-7123456789012345678-AbCd",
			},
			reject: []string{
				"https://www.linkedin.com/feed/update/urn:li:ugcPost:7123456789012345678",
				"https://www.linkedin.com/feed/update/urn:li:activity:7123456789012345678",
				"https://www.linkedin.com/posts/acme-inc_launch-update-activity-7123456789012345678-AbCd",
				"https://evil.linkedin.com/feed/update/urn:li:share:7123456789012345678",
				"https://linkedin.com.evil.test/feed/update/urn:li:share:7123456789012345678",
			},
		},
		{
			name:    "linkedin ugcPost slug",
			network: "linkedin",
			item: NativePostItem{
				ProviderPostID: "urn:li:ugcPost:7222333444555666777",
				ExternalURL:    "https://www.linkedin.com/feed/update/urn:li:ugcPost:7222333444555666777",
			},
			accept: []string{
				"https://www.linkedin.com/posts/acme-inc_video-release-ugcPost-7222333444555666777-XyZ1?utm_medium=member_desktop",
				"https://m.linkedin.com/feed/update/urn:li:ugcPost:7222333444555666777",
			},
			reject: []string{
				"https://www.linkedin.com/posts/acme-inc_video-release-share-7222333444555666777-XyZ1",
			},
		},
		{
			name:    "bluesky requires matching actor and rkey",
			network: "bluesky",
			item: NativePostItem{
				ProviderPostID: "at://did:plc:owner123/app.bsky.feed.post/3k2abc",
				ExternalURL:    "https://bsky.app/profile/founder.bsky.social/post/3k2abc",
			},
			accept: []string{
				"https://bsky.app/profile/founder.bsky.social/post/3k2abc",
				"https://www.bsky.app/profile/FOUNDER.BSKY.SOCIAL/post/3k2abc?utm_source=share",
				"https://bsky.app/profile/did:plc:owner123/post/3k2abc",
				"https://bsky.app/profile/did%3Aplc%3Aowner123/post/3k2abc",
			},
			reject: []string{
				"https://bsky.app/profile/stranger.bsky.social/post/3k2abc",
				"https://bsky.app/profile/did:plc:other999/post/3k2abc",
				"https://bsky.app/profile/founder.bsky.social/post/3k2xyz",
				"https://bsky.app/profile/founder.bsky.social/post/3k2abc/liked-by",
				"https://bsky.app.evil.test/profile/founder.bsky.social/post/3k2abc",
			},
		},
		{
			name:    "mastodon pins exact instance host and username",
			network: "mastodon",
			item: NativePostItem{
				ProviderPostID: "112233445566",
				ExternalURL:    "https://mastodon.social/@founder/112233445566",
			},
			accept: []string{
				"https://mastodon.social/@founder/112233445566",
				"https://MASTODON.SOCIAL/@FOUNDER/112233445566?utm_source=copy",
				"https://mastodon.social/users/founder/statuses/112233445566",
				"https://mastodon.social/web/statuses/112233445566",
				"https://mastodon.social/deck/@founder/112233445566",
			},
			reject: []string{
				"https://mastodon.social/@other/112233445566",
				"https://hachyderm.io/@founder/112233445566",
				"https://mastodon.social.evil.test/@founder/112233445566",
				"https://mastodon.social:8443/@founder/112233445566",
				"https://mastodon.social/@founder/112233445566/activity",
			},
		},
		{
			name:    "pixelfed pins exact instance host and supports p and @ paths",
			network: "pixelfed",
			item: NativePostItem{
				ProviderPostID: "778899",
				ExternalURL:    "https://pixelfed.social/p/founder/778899",
			},
			accept: []string{
				"https://pixelfed.social/p/founder/778899?utm_source=share",
				"https://pixelfed.social/@founder/778899",
				"https://pixelfed.social/i/web/post/778899",
				"https://pixelfed.social/users/founder/statuses/778899",
			},
			reject: []string{
				"https://pixelfed.social/p/other/778899",
				"https://pixelfed.de/p/founder/778899",
				"https://pixelfed.social.evil.test/p/founder/778899",
				"https://pixelfed.social/p/founder/778898",
			},
		},
		{
			name:    "peertube matches uuid and shortUUID on same instance",
			network: "peertube",
			item: NativePostItem{
				ProviderPostID:  "9c9de5e8-0a1e-484a-b099-e80766180a6d",
				IdentityAliases: []string{"k4b9XyZ2abc"},
				ExternalURL:     "https://video.example/w/k4b9XyZ2abc",
			},
			accept: []string{
				"https://video.example/w/k4b9XyZ2abc?start=15s",
				"https://video.example/videos/watch/9c9de5e8-0a1e-484a-b099-e80766180a6d?utm_source=share",
				"https://video.example/videos/watch/9C9DE5E8-0A1E-484A-B099-E80766180A6D",
				"https://video.example/videos/embed/k4b9XyZ2abc",
			},
			reject: []string{
				"https://other.video.example/w/k4b9XyZ2abc",
				"https://video.example.evil.test/w/k4b9XyZ2abc",
				"https://video.example/w/K4B9XYZ2ABC",
				"https://video.example/w/otherShort",
			},
		},
		{
			name:    "lemmy pins exact instance and rejects comment permalinks",
			network: "lemmy",
			item: NativePostItem{
				ProviderPostID: "4201",
				ExternalURL:    "https://lemmy.world/post/4201",
			},
			accept: []string{
				"https://lemmy.world/post/4201",
				"https://lemmy.world/post/4201/?scrollToComments=true&utm_source=share",
			},
			reject: []string{
				"https://lemmy.world/post/4201/99999",
				"https://lemmy.ml/post/4201",
				"https://lemmy.world.evil.test/post/4201",
				"https://lemmy.world/post/4202",
			},
		},
		{
			name:    "piefed pins exact instance",
			network: "piefed",
			item: NativePostItem{
				ProviderPostID: "200",
				ExternalURL:    "https://piefed.social/post/200",
			},
			accept: []string{
				"https://piefed.social/post/200/",
				"https://piefed.social/post/200?utm_medium=link",
			},
			reject: []string{
				"https://other.piefed.social/post/200",
				"https://piefed.social/post/201",
				"https://piefed.social/comment/200",
			},
		},
		{
			name:    "pinterest regional domains and seo slug",
			network: "pinterest",
			item: NativePostItem{
				ProviderPostID: "993607355001234567",
				ExternalURL:    "https://www.pinterest.com/pin/993607355001234567/",
			},
			accept: []string{
				"https://www.pinterest.com/pin/993607355001234567/",
				"https://pinterest.co.uk/pin/993607355001234567/?invite_code=abc&utm_source=share",
				"https://br.pinterest.com/pin/993607355001234567/",
				"https://www.pinterest.de/pin/launch-checklist--993607355001234567/",
			},
			reject: []string{
				"https://www.pinterest.com/pin/993607355001234568/",
				"https://www.pinterest.com/pin/--993607355001234567/",
				"https://pin.it/AbCdEf",
				"https://evil.pinterest.com/pin/993607355001234567/",
				"https://pinterest.com.evil.test/pin/993607355001234567/",
				"https://www.pinterest.com/pin/993607355001234567/feedback/",
			},
		},
		{
			name:    "googlebusiness preserves identity query params and ignores tracking",
			network: "googlebusiness",
			item: NativePostItem{
				ProviderPostID: "accounts/1/locations/42/localPosts/post1",
				ExternalURL:    "https://local.google.com/place?id=123456&use=posts&lpsid=987654",
			},
			accept: []string{
				"https://local.google.com/place?id=123456&use=posts&lpsid=987654",
				"https://local.google.com/place?lpsid=987654&id=123456&use=posts&utm_source=gmb&hl=en&gclid=xyz&g_st=ic",
			},
			reject: []string{
				"https://local.google.com/place?id=123456&use=posts&lpsid=000000",
				"https://local.google.com/place?id=999999&use=posts&lpsid=987654",
				"https://local.google.com/place?id=123456&use=posts",
				"https://local.google.com.evil.test/place?id=123456&use=posts&lpsid=987654",
				"https://search.google.com/place?id=123456&use=posts&lpsid=987654",
			},
		},
		{
			name:    "googlebusiness short link",
			network: "googlebusiness",
			item: NativePostItem{
				ProviderPostID: "accounts/1/locations/42/localPosts/post2",
				ExternalURL:    "https://posts.gle/AbCdEf",
			},
			accept: []string{
				"https://posts.gle/AbCdEf?utm_source=share",
			},
			reject: []string{
				"https://posts.gle/OtherCode",
				"https://posts.gle.evil.test/AbCdEf",
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			for _, good := range tc.accept {
				require.True(t, ExternalPostURLMatches(tc.network, good, tc.item), "expected match for %q", good)
			}
			for _, bad := range tc.reject {
				require.False(t, ExternalPostURLMatches(tc.network, bad, tc.item), "expected rejection for %q", bad)
			}
		})
	}
}

func TestExternalPostURLMatchesRejectsUnsupportedNetworksAndMalformedInputs(t *testing.T) {
	t.Parallel()

	// X is barred from all external tracking and must never match.
	xItem := NativePostItem{
		ProviderPostID: "1845678901234567890",
		ExternalURL:    "https://x.com/i/web/status/1845678901234567890",
	}
	for _, network := range []string{"x", "twitter", "X", "TWITTER"} {
		require.False(t, ExternalPostURLMatches(network, "https://x.com/founder/status/1845678901234567890", xItem), "network %q must never match", network)
		require.False(t, ExternalPostURLMatches(network, "https://twitter.com/founder/status/1845678901234567890", xItem), "network %q must never match", network)
	}

	item := NativePostItem{
		ProviderPostID: "123",
		ExternalURL:    "https://t.me/channel/123",
	}
	for _, network := range []string{"", "x", "twitter", "telegram", "discord", "slack", "snapchat", "devnull", "unknown"} {
		require.False(t, ExternalPostURLMatches(network, string(item.ExternalURL), item), "network %q must not match", network)
	}

	ytItem := NativePostItem{
		ProviderPostID: "dQw4w9WgXcQ",
		ExternalURL:    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
	}
	for _, bad := range []string{
		"",
		"   ",
		"javascript:alert(1)",
		"data:text/html,hi",
		"https://www.youtube.com\\@evil.test/watch?v=dQw4w9WgXcQ",
		"https://www.youtube.com/watch?v=dQw4w9WgXcQ%ZZ",
		"https://www.youtube.com/shorts/dQw4w9WgXcQ%2fextra",
		"https://www.youtube.com./watch?v=dQw4w9WgXcQ",
	} {
		require.False(t, ExternalPostURLMatches("youtube", bad, ytItem), "malformed URL %q must be rejected", bad)
	}

	// Cross-network mismatch must always be rejected.
	require.False(t, ExternalPostURLMatches("youtube", "https://www.tiktok.com/@owner/video/123", NativePostItem{
		ProviderPostID: "123",
		ExternalURL:    "https://www.tiktok.com/@owner/video/123",
	}))
	// Empty item never matches.
	require.False(t, ExternalPostURLMatches("youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", NativePostItem{}))
}
