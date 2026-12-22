// Preview tools describe native layouts, not OpenPost publishing integrations.
export const previewTools = [
  {
    platform: "x",
    slug: "x-post-preview",
    name: "X post preview",
    title: "Free X post preview - OpenPost",
    description: "Check a short post, a reply thread, a quoted post, or a poll before sharing it.",
    checks: [
      "Read the opening before expanding the post. If the second thought needs room, split it into a reply thread.",
      "Check how a link card stacks up against an attached image, and read your intro without the quoted post carrying it.",
    ],
  },
  {
    platform: "bluesky",
    slug: "bluesky-post-preview",
    name: "Bluesky post preview",
    title: "Free Bluesky post preview - OpenPost",
    description: "Check thread continuity, image descriptions, quoted posts, and link cards.",
    checks: [
      "Test a four-image grid with mixed portrait and landscape crops, and write alt text that describes what is actually in each image.",
      "Quoted posts and link cards take different room below the text. Read the opener alongside every reply in the thread.",
    ],
  },
  {
    platform: "mastodon",
    slug: "mastodon-post-preview",
    name: "Mastodon post preview",
    title: "Free Mastodon post preview - OpenPost",
    description: "Review a federated handle, content warning, poll, or thread. Server limits vary.",
    checks: [
      "Tell people what sits behind a content warning, then expand it in the preview to check the hidden text.",
      "Keep the full federated handle easy to read. Attachment and poll limits vary by Mastodon server.",
    ],
  },
  {
    platform: "pixelfed",
    slug: "pixelfed-post-preview",
    name: "Pixelfed post preview",
    title: "Free Pixelfed post preview - OpenPost",
    description:
      "Review a photo caption and album in its feed context. Album limits vary by server.",
    checks: [
      "Lead with the photo, then check how the caption reads underneath. Step through the carousel controls to inspect every frame.",
      "Album limits depend on your Pixelfed server, so check the cap before assembling a large set.",
    ],
  },
  {
    platform: "peertube",
    slug: "peertube-post-preview",
    name: "PeerTube post preview",
    title: "Free PeerTube post preview - OpenPost",
    description: "Review your video title, description, and player in a watch page.",
    checks: [
      "Check that the title explains the video before anyone hits play, and see how it sits beside the channel name on the watch page.",
      "Load your real video file to check its frame ratio and poster. PeerTube themes and server settings can change the surrounding layout.",
    ],
  },
  {
    platform: "lemmy",
    slug: "lemmy-post-preview",
    name: "Lemmy post preview",
    title: "Free Lemmy post preview - OpenPost",
    description: "Check a community post title, body, image, and linked page.",
    checks: [
      "Make the title stand on its own without the body text, including enough context for readers coming from another community.",
      "Community names, votes, and link thumbnails crowd a compact feed. Switch to a narrow width before posting a long title.",
    ],
  },
  {
    platform: "piefed",
    slug: "piefed-post-preview",
    name: "PieFed post preview",
    title: "Free PieFed post preview - OpenPost",
    description: "Review the title and body of a community discussion with its image or link.",
    checks: [
      "Write a clear discussion title, set the community in Post details, and check how it wraps at phone width.",
      "Compare a linked page against an uploaded image. Community rules and instance settings sit outside this preview.",
    ],
  },
  {
    platform: "linkedin",
    slug: "linkedin-post-preview",
    name: "LinkedIn post preview",
    title: "Free LinkedIn post preview - OpenPost",
    description: "Review a professional post, multi-image layout, poll, or document card.",
    checks: [
      "Check the first two lines next to your name and headline, then expand the post to see where the ending lands.",
      "Your lead image sets the grid for multi-photo posts. Compare a portrait and landscape opener, or switch to Document to check a PDF card.",
    ],
  },
  {
    platform: "threads",
    slug: "threads-post-preview",
    name: "Threads post preview",
    title: "Free Threads post preview - OpenPost",
    description: "Check conversational copy, replies, quoted posts, and photo carousels.",
    checks: [
      "Keep paragraphs short and check every reply in a thread. Read your own opener separately from the quoted post below it.",
      "Photo carousels pull attention away from the caption. Step through each photo, then check the copy alone in Post card view.",
    ],
  },
  {
    platform: "instagram",
    slug: "instagram-post-preview",
    name: "Instagram post preview",
    title: "Free Instagram post preview - OpenPost",
    description: "Review captions and media in a feed post, carousel, Story, or Reel.",
    checks: [
      "Compare a feed post against a vertical Story or Reel, and keep faces and text clear of usernames, captions, and buttons.",
      "Step through the carousel controls on every slide. The first photo needs to carry the post before anyone swipes.",
    ],
  },
  {
    platform: "facebook",
    slug: "facebook-post-preview",
    name: "Facebook post preview",
    title: "Free Facebook post preview - OpenPost",
    description: "Check page identity, post copy, photos, linked pages, Stories, and Reels.",
    checks: [
      "Check your page name alongside the opening lines. Link cards, photo sets, and Reels each put your caption in a different spot.",
      "Preview Stories and Reels at phone width so key text stays clear of the page header and action buttons.",
    ],
  },
  {
    platform: "youtube",
    slug: "youtube-post-preview",
    name: "YouTube post preview",
    title: "Free YouTube post preview - OpenPost",
    description: "Review a video title and watch page, or check a vertical Short.",
    checks: [
      "See if the title still makes sense once it wraps. Use the watch page for regular videos and Short for vertical clips.",
      "Check the title, thumbnail, video ratio, and channel name together before anyone presses play.",
    ],
  },
  {
    platform: "tiktok",
    slug: "tiktok-post-preview",
    name: "TikTok post preview",
    title: "Free TikTok post preview - OpenPost",
    description: "Check vertical video overlays or the first impression of a photo carousel.",
    checks: [
      "Check vertical clips with the caption and side buttons visible so on-screen text doesn’t land behind them.",
      "For photo posts, step through the opener and every slide after it. Each image should make sense on its own.",
    ],
  },
  {
    platform: "pinterest",
    slug: "pinterest-post-preview",
    name: "Pinterest post preview",
    title: "Free Pinterest post preview - OpenPost",
    description: "Review a Pin image, title, description, and destination card.",
    checks: [
      "People see the portrait crop before the description, so check the framing and write a title that names what’s inside.",
      "Verify the destination domain and account name. Standard Pins take one image, and this tool doesn’t create ads.",
    ],
  },
  {
    platform: "reddit",
    slug: "reddit-post-preview",
    name: "Reddit post preview",
    title: "Free Reddit post preview - OpenPost",
    description: "Check a community post title, discussion text, image gallery, or poll.",
    previewOnly: true,
    checks: [
      "Set the subreddit in the community field and check long titles on a small screen, since people judge the title before opening the body.",
      "Use the gallery controls for multi-image posts or add a poll. Each subreddit sets its own rules on which post types are allowed.",
    ],
  },
  {
    platform: "googlebusiness",
    slug: "googlebusiness-post-preview",
    name: "Google Business post preview",
    title: "Free Google Business post preview - OpenPost",
    description: "Review a business update and image in a local business profile.",
    checks: [
      "Pick update, event, or offer in Post details. Events need a title and dates, and offers can include a coupon code and terms.",
      "Check the action button next to your copy and make sure the business name clearly identifies the location.",
    ],
  },
  {
    platform: "discord",
    slug: "discord-post-preview",
    name: "Discord post preview",
    title: "Free Discord post preview - OpenPost",
    description: "Check a channel message, attachments, linked content, and a reply thread.",
    checks: [
      "Set the channel name in the context field and make sure the first line reads clearly inside a busy chat.",
      "Check attachments and link embeds alongside your message. This preview doesn’t check server permissions or upload size limits.",
    ],
  },
  {
    platform: "telegram",
    slug: "telegram-post-preview",
    name: "Telegram post preview",
    title: "Free Telegram post preview - OpenPost",
    description: "Review a channel message, its media album, and caption.",
    checks: [
      "Check the message inside the channel view and put the main point near the start of the caption.",
      "For media albums, check the item order and make sure the channel name stays readable at phone width.",
    ],
  },
];
