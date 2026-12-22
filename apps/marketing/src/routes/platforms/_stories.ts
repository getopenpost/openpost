import { PLATFORM_LIMITS } from '@openpost/platform-text';
import { TELEGRAM_CAPTION_LIMIT } from '../_marketing';

export type ChannelStory = {
	title: string;
	intro: string;
	angle: string;
	example: string;
	preview?: { image: string; alt: string; title?: string };
	visual: 'main' | 'image-editor' | 'video-editor' | 'calendar';
	sections: readonly { title: string; text: string }[];
	ideas: readonly string[];
	question: string;
	answer: string;
};

const studioPhoto = {
	image: '/assets/marketing/studio-cup.webp',
	alt: 'Illustrative green ceramic cup and saucer on a pottery studio workbench'
};

const channelStories = {
	facebook: {
		preview: studioPhoto,
		title: 'Keep your Facebook Page active all week',
		intro:
			'Customers check your Facebook Page for weekend hours and fresh stock. Schedule Page posts, photo sets, and Stories in one sitting.',
		angle: 'Show what’s on the shelf before they drive over',
		example:
			'Saturday hours: 10 to 4. We just unloaded the green stoneware cups from the kiln, with six sets held for walk-ins.',
		visual: 'image-editor',
		sections: [
			{
				title: 'Post shop news before Friday sneaks up',
				text: 'Write up a restock, holiday hours, or weekend pop-up, add up to ten photos, and preview before scheduling.'
			},
			{
				title: 'Put prices or hours right onto the photo',
				text: 'Crop product shots, add a headline, and reuse your logo and templates in the Image Editor.'
			},
			{
				title: 'Queue the launch and the reminder together',
				text: 'Schedule Tuesday’s sneak peek and Saturday’s reminder beside your other networks on one calendar.'
			}
		],
		ideas: [
			'This weekend’s shop hours with a counter photo',
			'A photo set of a fresh shipment just unpacked',
			'An answer to the parking question people keep messaging'
		],
		question: 'Can I post to my personal Facebook profile or a Group?',
		answer:
			'OpenPost connects only to Facebook Pages where your Meta account has management permissions. Personal profiles and Groups are unsupported.'
	},
	linkedin: {
		title: 'Schedule LinkedIn posts before your week fills up',
		intro:
			'Most LinkedIn readers decide at the “See more” fold. Draft your update, attach a PDF or video, and schedule it to your profile or company Page.',
		angle: 'Your next LinkedIn post is in Tuesday’s work',
		example:
			'We cut onboarding from five screens to two after watching four users stall on step three. Here’s what we deleted.',
		visual: 'main',
		sections: [
			{
				title: 'Turn a work note into a post',
				text: 'Capture a shipping decision or customer call while it’s fresh. Use AI writing to test an opening, then edit in your voice.'
			},
			{
				title: 'Attach a PDF deck or follow-up comment',
				text: 'Pair a 3,000-character post with a swipeable PDF document or queue a comment-style continuation underneath.'
			},
			{
				title: 'Keep your profile and company Page distinct',
				text: 'Write personally on your profile and focus on product news on your company Page from the same draft.'
			}
		],
		ideas: [
			'A pricing or product trade-off you made this month',
			'A five-slide PDF walking through one feature',
			'A bug report that changed how you build'
		],
		question: 'Can I post to both my profile and a company Page?',
		answer:
			'OpenPost supports personal profiles and company Pages when a connected member has Page permissions, subject to what LinkedIn grants that account.'
	},
	tiktok: {
		preview: studioPhoto,
		title: 'Cut and schedule your next TikTok clip',
		intro:
			'Two seconds of dead air gets swiped past on TikTok. Trim the clip, add captions, and schedule video or photo posts in OpenPost.',
		angle: 'Show the finished piece in the first second',
		example:
			'Trimming, firing, and glazing this stoneware cup in 30 seconds. The green glaze runs dark around the rim at cone 6.',
		visual: 'video-editor',
		sections: [
			{
				title: 'Trim the slow start in your browser',
				text: 'Cut stumbles, burn in captions, and frame 9:16 video in the desktop Video Editor while keeping the project saved.'
			},
			{
				title: 'Keep captions beside the exported clip',
				text: 'Draft your video caption or 35-photo post copy next to the file so a whole batch stays organized.'
			},
			{
				title: 'Reuse the vertical cut on Reels and Shorts',
				text: 'Send the exported clip to Instagram or YouTube with fresh captions after checking each account’s posting options.'
			}
		],
		ideas: [
			'A 25-second clip opening on the finished product',
			'A photo post walking through your packing table',
			'A camera reply to one comment from last week'
		],
		question: 'Can I choose who sees my TikTok video?',
		answer:
			'TikTok supplies the privacy options for your connected account; check them before scheduling, as some accounts restrict uploads to private.'
	},
	instagram: {
		preview: studioPhoto,
		title: 'Schedule Instagram posts, Reels, and Stories',
		intro:
			'A good photo falls apart when Instagram crops the edges off. Frame feed shots, carousels, or Reels in OpenPost and schedule the week.',
		angle: 'One studio shoot can cover the whole week',
		example:
			'First kiln opening of the forest-green batch. Twelve stoneware mugs, tested for hot coffee and dishwashers. On the shelf Friday at 10.',
		visual: 'image-editor',
		sections: [
			{
				title: 'Crop and build carousels before uploading',
				text: 'Fix the crop, tune colors, and design multi-slide posts in the Image Editor, next to the draft.'
			},
			{
				title: 'Cut a vertical Reel from studio footage',
				text: 'Trim pauses, add captions, and export 9:16 video in the desktop Video Editor with your project kept for recuts.'
			},
			{
				title: 'Map feed posts, Stories, and Reels together',
				text: 'Schedule product drops on one calendar and write an Instagram-specific caption when the same shoot goes elsewhere.'
			}
		],
		ideas: [
			'A four-slide carousel from raw material to shipping box',
			'A 20-second Reel starting with the finished piece',
			'A Story snapshot while packing Friday’s orders'
		],
		question: 'Which Instagram accounts can I connect?',
		answer:
			'A Business or Creator account connected to a Facebook Page. Personal profiles aren’t supported, and the formats you get depend on the account.'
	},
	x: {
		title: 'Schedule X posts without living in the feed',
		intro:
			'280 characters disappears fast once you paste a link. OpenPost checks your account’s real limit, threads longer drafts in order, and posts on schedule.',
		angle: 'Every reply ordered and readable before it posts',
		example:
			'We rewrote our pricing page in an hour this morning. Two notes from cutting half the words off it:',
		visual: 'main',
		sections: [
			{
				title: 'Turn a long thought into a clean thread',
				text: 'Draft the whole chain in the thread composer, reorder replies cleanly, and read it end to end before scheduling.'
			},
			{
				title: 'Count links the way X counts them',
				text: 'See weighted characters as you type against your connected account’s limit, from standard 280 up to subscribed long posts.'
			},
			{
				title: 'Keep launch day out of your browser tabs',
				text: 'Queue the announcement, screenshot, and follow-up together, then adapt the same draft for LinkedIn or Bluesky.'
			}
		],
		ideas: [
			'A changelog note with a screenshot of the change',
			'A three-post thread on a bug you just fixed',
			'A link to your essay with the best paragraph quoted'
		],
		question: 'Can I write longer posts with an X subscription?',
		answer:
			'When X confirms a Basic, Premium, or Premium+ tier on your account, OpenPost enables longer posts; otherwise it uses the 280-character limit.'
	},
	bluesky: {
		title: 'Schedule Bluesky threads and link posts',
		intro:
			'Bluesky gives you 300 characters and a proper link card. Connect with an app password and schedule posts, threads, or media ahead.',
		angle: 'Share a real link and why it’s worth reading',
		example:
			'Pushed a fix so drafts remember which tab you had open when you restart the browser. Tiny thing, saved me three annoyed clicks today.',
		visual: 'main',
		sections: [
			{
				title: 'Check rich link cards before publishing',
				text: 'Stay under 300 characters, attach up to four images or a link card, and inspect the AT Protocol preview first.'
			},
			{
				title: 'Split longer updates into reply threads',
				text: 'Draft each reply in sequence under 300 characters so the whole thought lands in order.'
			},
			{
				title: 'Keep Bluesky casual while reusing your news',
				text: 'Schedule the same release across your calendar with looser wording and its own screenshots or MP4 video.'
			}
		],
		ideas: [
			'A blog link with the one finding worth highlighting',
			'A Friday changelog screenshot showing what got fixed',
			'An open question for builders in your niche'
		],
		question: 'Do I have to enter my main Bluesky password?',
		answer:
			'Create a dedicated app password in Bluesky’s settings instead, so you can revoke OpenPost’s access anytime without changing your main login.'
	},
	mastodon: {
		title: 'Schedule Mastodon posts to your own server',
		intro:
			'Your Mastodon server sets its own character limit, and readers expect alt text. Connect your instance, keep content warnings intact, and schedule ahead.',
		angle: 'Respect your instance’s norms without posting by hand',
		example:
			'Wrapped up the export dialog this afternoon, wrote up two accessibility snags from testing, and pushed the branch for anyone wanting to try it.',
		visual: 'main',
		sections: [
			{
				title: 'Connect your own public Mastodon server',
				text: 'Sign in on any public HTTPS instance. OpenPost reads your server’s character and media rules rather than assuming default limits.'
			},
			{
				title: 'Keep alt text and content warnings attached',
				text: 'Write image descriptions, add a content warning when needed, pick visibility, and chain replies into a thread.'
			},
			{
				title: 'Drop the corporate tone for the fediverse',
				text: 'Reuse the launch update from LinkedIn, rewritten in plain language for your Mastodon followers.'
			}
		],
		ideas: [
			'An open-source tool you genuinely used this week',
			'A build update with alt text explaining the screenshot',
			'A thread on a technical trade-off and what surprised you'
		],
		question: 'Can I connect a self-hosted or niche Mastodon server?',
		answer:
			'Any public HTTPS Mastodon server that allows app registration works, and OpenPost enforces the character and media limits that server reports.'
	},
	pixelfed: {
		title: 'Schedule Pixelfed photo posts and albums',
		intro:
			'Pixelfed is built for photographs and real alt text, with limits set by your server. Arrange albums, describe each frame, and schedule ahead.',
		angle: 'Every frame ordered and described before publishing',
		example:
			'Late sun across the cedar drying racks. Four frames from today’s print run, each tagged with paper weight and alt text.',
		visual: 'image-editor',
		sections: [
			{
				title: 'Order up to four photos before publishing',
				text: 'Arrange a single shot or four-photo album with one caption and review the sequence before it posts.'
			},
			{
				title: 'Keep alt text and content warnings intact',
				text: 'Per-image descriptions, content warnings, and sensitive-media flags travel with every photo and never get stripped.'
			},
			{
				title: 'Validate against your instance’s limits',
				text: 'Server rules vary across Pixelfed instances, so OpenPost checks your connected server’s photo and album caps before scheduling.'
			}
		],
		ideas: [
			'A four-photo studio series with material notes in alt text',
			'Close-up details of a finished batch before packing',
			'A workshop photo with a short note on the light'
		],
		question: 'Can I connect my own Pixelfed server?',
		answer:
			'Any public HTTPS Pixelfed instance that permits app registration works, using the photo and album limits reported by that server.'
	},
	peertube: {
		title: 'Upload and schedule to your PeerTube channel',
		intro:
			'One PeerTube login often owns several channels, and transcoding takes time. Pick the channel, attach captions, and track processing live.',
		angle: 'Land every video in the right subscriber feed',
		example:
			'Two-minute tour of our self-hosted dashboard, uploaded with English WebVTT captions and chapter timestamps.',
		visual: 'video-editor',
		sections: [
			{
				title: 'Connect the exact channel subscribers follow',
				text: 'Choose the target channel during setup so tutorials and release demos land where viewers expect them.'
			},
			{
				title: 'Resume dropped uploads without duplicates',
				text: 'Send title, description, tags, language, privacy, thumbnail, and captions together; interrupted transfers pick up cleanly.'
			},
			{
				title: 'Wait for confirmed transcoding',
				text: 'OpenPost tracks your instance’s transcoding queue and marks a video published only after the server confirms it.'
			}
		],
		ideas: [
			'A screencast demo uploaded with WebVTT captions',
			'A recorded talk archived to your teaching channel',
			'A release walkthrough with a custom thumbnail'
		],
		question: 'Which PeerTube channel receives my uploads?',
		answer:
			'Uploads go to the specific channel you pick during setup; connect additional channels under the same login as separate destinations.'
	},
	lemmy: {
		title: 'Post to Lemmy communities without looking spammy',
		intro:
			'Lemmy’s subreddit-like communities have strict sidebar rules and active moderators. Keep the rules beside your draft and answer replies from your inbox.',
		angle: 'Read the community’s sidebar rules while drafting',
		example:
			'Moved our analytics to a $6 VPS six months ago. Here are the disk numbers, two broken cron jobs, and what we’d change.',
		visual: 'main',
		sections: [
			{
				title: 'Write for one community at a time',
				text: 'Each variant targets one Lemmy community with its own title and Markdown body, keeping every submission intentional.'
			},
			{
				title: 'Check posting rules before queuing',
				text: 'Sidebar rules stay beside your draft, and OpenPost rechecks moderator-only restrictions right before submitting.'
			},
			{
				title: 'Stay in the discussion from your inbox',
				text: 'Reply to comments directly. If a moderator removes a post, OpenPost reports the status and never reposts it.'
			}
		],
		ideas: [
			'A post-mortem written for a self-hosting community',
			'A specific question backed by your setup details',
			'A release note trimmed to what that group uses'
		],
		question: 'Do I need an account on every community’s server?',
		answer:
			'Connect your home Lemmy instance (0.19 series) and OpenPost resolves federated communities elsewhere, keeping identically named communities on separate servers distinct.'
	},
	piefed: {
		title: 'Schedule posts to PieFed communities natively',
		intro:
			'PieFed runs its own federated community engine and API. Connect natively, see local posting warnings, and read replies in your inbox.',
		angle: 'Built for PieFed’s native API',
		example:
			'Dropped three dependencies from our Go backup script this week. Sharing timings and curious how others handle retention.',
		visual: 'main',
		sections: [
			{
				title: 'Tailor each title to one PieFed community',
				text: 'Each variant targets one group with its own headline, link, and Markdown body.'
			},
			{
				title: 'Spot local notices before delivery',
				text: 'Community rules stay beside the editor, and permissions recheck before sending.'
			},
			{
				title: 'Answer threads from your inbox',
				text: 'Follow PieFed comments inside OpenPost. Removed posts report their status and never auto-retry.'
			}
		],
		ideas: [
			'A Markdown breakdown of a tool you adopted',
			'A link titled for that specific group',
			'Results from an earlier community question'
		],
		question: 'How does OpenPost handle PieFed compared to Lemmy?',
		answer:
			'Both share the community composer, while PieFed runs on its own native API adapter for auth, lookup, validation, and replies.'
	},
	threads: {
		title: 'Schedule Threads posts and reply chains',
		intro:
			'Threads moves on quick 500-character notes where stiff launch copy gets scrolled past. Save thoughts mid-day, chain replies or carousels, and schedule.',
		angle: 'Write it the way you’d text a founder friend',
		example:
			'Shop owners: did free shipping over $50 actually raise your average order, or did everyone just toss in a $6 sticker to hit it?',
		visual: 'calendar',
		sections: [
			{
				title: 'Catch half-baked ideas between meetings',
				text: 'Drop a rough line into drafts now, then tighten the hook, add photos, or attach two replies later.'
			},
			{
				title: 'Loosen up launch news for Threads',
				text: 'Reuse your LinkedIn announcement in a lighter voice and check the 500-character cap before scheduling.'
			},
			{
				title: 'Space questions between product updates',
				text: 'Use the calendar so promos, progress shots, and casual questions spread across the week.'
			}
		],
		ideas: [
			'One small-business chore you still put off',
			'A question with two real options to debate',
			'A phone shot of the desk behind a release'
		],
		question: 'Can I schedule images, carousels, and video on Threads?',
		answer:
			'OpenPost supports text, single images or videos, 2 to 20 item carousels, and reply chains on Threads, depending on your connected account.'
	},
	youtube: {
		preview: { ...studioPhoto, title: 'Glazing our green stoneware cup' },
		title: 'Edit, thumbnail, and schedule YouTube uploads',
		intro:
			'Uploading the file is only half of YouTube; thumbnails and descriptions eat the rest of the afternoon. Edit, design, and schedule together.',
		angle: 'Record the walkthrough once and link it everywhere',
		example:
			'Studio walkthrough from raw clay to kiln opening, with the clay body, cone-6 glaze recipe, and firing schedule linked below.',
		visual: 'video-editor',
		sections: [
			{
				title: 'Trim pauses out of your screen recording',
				text: 'Capture screen, camera, and mic, then cut dead air and add captions in the desktop Video Editor.'
			},
			{
				title: 'Design the thumbnail beside the draft',
				text: 'Build a readable thumbnail in the Image Editor and keep title, description links, privacy, and playlist attached.'
			},
			{
				title: 'Export a vertical Short from the same edit',
				text: 'Reopen your timeline for a 9:16 cut for Shorts, Reels, or TikTok with a fresh title per network.'
			}
		],
		ideas: [
			'A three-minute walkthrough answering your top support ticket',
			'A before-and-after demo of what shipped this sprint',
			'A 40-second Short pulled from a longer tutorial'
		],
		question: 'Will my YouTube video go public right away?',
		answer:
			'YouTube processes uploads before playback, so check processing and visibility; unaudited Google projects can also force uploads private until approved.'
	},
	discord: {
		title: 'Schedule Discord updates through a channel webhook',
		intro:
			'Your Discord members shouldn’t hear about a launch from X first. Connect a channel webhook and schedule announcements with files alongside your social posts.',
		angle: 'Keep #announcements in sync with launch day',
		example:
			'v2.4 is live: dark-mode exports fixed and CSV import runs twice as fast. Drop weird edge cases in #bug-reports and we’ll patch today.',
		visual: 'calendar',
		sections: [
			{
				title: 'Send release notes straight to #announcements',
				text: 'Paste an incoming webhook URL, attach up to ten screenshots or files, and schedule without accidentally pinging roles.'
			},
			{
				title: 'Queue event reminders while planning',
				text: 'Write the office-hours invite and one-hour nudge together so nobody has to remember to paste it at 3 p.m.'
			},
			{
				title: 'Give members deeper notes than the public feed',
				text: 'Post a short teaser on social networks and put the full changelog and links in your Discord variant.'
			}
		],
		ideas: [
			'Release notes with screenshots and where to report bugs',
			'An office-hours reminder with the exact UTC time',
			'A starter list of links for new members'
		],
		question: 'Can OpenPost read messages in my Discord server?',
		answer:
			'OpenPost uses an incoming channel webhook, which only sends or deletes its own messages and cannot read conversations or your server inbox.'
	},
	telegram: {
		title: 'Schedule Telegram channel posts from your calendar',
		intro:
			'Telegram posts land straight in your readers’ chat list. Connect your channel with one bot command and schedule text or media groups ahead.',
		angle: 'Send broadcast updates when subscribers are awake',
		example:
			'Stock alert for subscribers: 20 early-bird workshop seats just opened for next Thursday. Registration link closes at midnight.',
		visual: 'calendar',
		sections: [
			{
				title: 'Connect your channel or group with one command',
				text: 'Add the OpenPost bot as a posting admin, run the one-time command in that chat, and refresh accounts.'
			},
			{
				title: 'Check the media caption cutoff as you write',
				text: `Draft up to ${PLATFORM_LIMITS.telegram.charLimit.toLocaleString('en-US')} text characters, or group ten media files under a ${TELEGRAM_CAPTION_LIMIT.toLocaleString('en-US')}-character caption, verified live.`
			},
			{
				title: 'Track reactions on new posts going forward',
				text: 'OpenPost counts reactions on messages sent after connecting the bot and never backfills older chat history.'
			}
		],
		ideas: [
			'An early-access link for subscribers before launch',
			'A short maintenance notice with the timezone',
			'A three-photo progress bundle with one crisp caption'
		],
		question: 'Which Telegram chats can I connect?',
		answer:
			'Any channel or group where the OpenPost bot is an admin allowed to post; run the one-time command inside that chat within 15 minutes.'
	},
	devnull: {
		title: 'Schedule dev/null commits without opening a terminal',
		intro:
			'dev/null posts are SSH-signed commits from the command line. Add a dedicated key once, attach screenshots, and schedule when each commit lands.',
		angle: 'Signed with your SSH key, queued on your calendar',
		example:
			'Swapped S3 media downloads to stream on the caller context instead of a 10s timeout. Large video exports stopped flaking overnight.',
		visual: 'calendar',
		sections: [
			{
				title: 'Sign commits automatically with a dedicated key',
				text: 'Pair your dev/null username with a passphrase-free SSH key on GitHub. OpenPost signs payloads just like the official script.'
			},
			{
				title: 'Add screenshots and let links unfurl',
				text: `Write 3 to ${PLATFORM_LIMITS.devnull.charLimit.toLocaleString('en-US')} characters with up to three images and inline replies; your first link unfurls on its own.`
			},
			{
				title: 'Verify one commit while waiting on approval',
				text: 'New dev/null accounts stay pending until approved, so confirm your first commit goes public before scheduling the week.'
			}
		],
		ideas: [
			'A short engineering note on a bug you tracked down',
			'A changelog commit with the repo or demo link',
			'A screenshot of a profiler win or UI cleanup'
		],
		question: 'Does OpenPost store my SSH private key?',
		answer:
			'OpenPost stores the key encrypted solely to sign dev/null commits like the official script; use a dedicated passphrase-free key linked on GitHub.'
	}
} satisfies Record<string, ChannelStory>;

export function getChannelStory(slug: string): ChannelStory | undefined {
	return Object.entries(channelStories).find(([key]) => key === slug)?.[1];
}
