import {
	browserExtensions,
	previewTools,
	type PreviewTool
} from '@openpost/social-images/marketing';
import type { MarketingToolSlug } from '../_marketing';
import { mediaArticles } from './_media-articles';

type ToolArticle = {
	title: string;
	description: string;
	privacy: string;
	steps: readonly string[];
	sections: readonly { title: string; paragraphs: readonly string[] }[];
	questions: readonly { question: string; answer: string }[];
};

// SAFETY: Every catalog entry contributes one article under its canonical preview-tool slug.
// Preview-only entries (marked with `previewOnly` on the catalogue entry) get an
// explicit no-publishing section derived from that marker, never a hardcoded string.
function previewOnlySection(tool: PreviewTool): ToolArticle['sections'] {
	if (!tool.previewOnly) return [];
	const platformName = tool.name.replace(' post preview', '');
	return [
		{
			title: `OpenPost does not publish to ${platformName}`,
			paragraphs: [
				`This preview shows ${platformName}’s native layout so you can check copy and media. OpenPost does not publish to ${platformName}, so paste the finished post into ${platformName} yourself.`
			]
		}
	];
}

function previewArticle(tool: PreviewTool): ToolArticle {
	const platformName = tool.name.replace(' post preview', '');
	return {
		title: tool.name,
		description: tool.description,
		privacy:
			'Text and local files stay in your browser until you continue in OpenPost. Public media URLs load from their own hosts.',
		steps: [
			'Write your post and pick a format.',
			'Add account details and media in Post details.',
			'Compare Full page and Post card across screen widths.'
		],
		sections: [
			{
				title: `Check these details before posting to ${platformName}`,
				paragraphs: tool.checks
			},
			...previewOnlySection(tool),
			{
				title: 'This preview approximates the live layout',
				paragraphs: [
					'Previews show native network layouts without connecting to a live account or publishing anything. Network apps, account types, and server settings can change the final crop, wrap, and limits, and a preview doesn’t guarantee a format can be published through OpenPost.'
				]
			}
		],
		questions: [
			{
				question: 'Do I need an account?',
				answer: 'No. Edit and preview without signing in.'
			},
			{
				question: 'Can I preview the whole page?',
				answer:
					'Yes. Switch between Full page for the surrounding feed or watch page, and Post card for the post alone.'
			},
			{
				question: 'Are my files uploaded?',
				answer:
					'No. Local files stay in your browser while you preview. Schedule this post sends the draft to OpenPost and uploads files only after you sign in; closing or refreshing clears the draft.'
			}
		]
	};
}

const previewArticles = Object.fromEntries(
	previewTools.map((tool) => [tool.slug, previewArticle(tool)] satisfies [string, ToolArticle])
);

const authoredArticles = {
	'multi-platform-character-counter': {
		title: 'Social media character counter',
		description: 'Paste your post. See how it fits on each channel.',
		privacy: 'Your text stays in your browser until you continue in OpenPost.',
		steps: [
			'Paste or type your draft.',
			'Check the limits for each network you use.',
			'Trim anything over the cap.'
		],
		sections: [
			{
				title: 'One draft fits LinkedIn and runs over on X or Bluesky',
				paragraphs: [
					'This counter shows total characters, words, and lines alongside each network’s limit, so you catch overflows before pasting into separate apps. Write the full update first, then trim tighter versions or break longer posts into a thread.'
				]
			},
			{
				title: 'Networks count emoji, links, and line breaks differently',
				paragraphs: [
					'Composed emoji can count as several characters depending on the network, and X counts links and some characters under its own rules. Spaces, punctuation, and line breaks take space too.',
					'Paste the finished draft with your real link and hashtags, since a URL can push a draft over the line. Network rules change without notice, so verify the final count before posting.'
				]
			}
		],
		questions: [
			{
				question: 'Does this count words and emoji?',
				answer:
					'Yes. It counts words, lines, and visible characters, including composed emoji, and applies network-specific rules such as X link length.'
			},
			{
				question: 'Will a post that fits always publish?',
				answer:
					'This tool checks text length only. Account permissions, attached media, and each network’s other posting rules still apply.'
			},
			{
				question: 'Do I need an OpenPost account?',
				answer: 'No. It runs in your browser and uploads nothing.'
			}
		]
	},
	'thread-splitter': {
		title: 'Thread splitter',
		description:
			'Split your draft to fit each network. Review the parts, then copy or schedule the thread.',
		privacy: 'Your draft stays in your browser until you continue in OpenPost.',
		steps: [
			'Paste your full draft.',
			'Pick a network and optional numbering.',
			'Copy the parts or click Schedule this thread.'
		],
		sections: [
			{
				title: 'The splitter breaks your draft on paragraphs, sentences, and words',
				paragraphs: [
					'Paste a full launch post or walkthrough and pick X, Bluesky, Mastodon, Threads, or LinkedIn. The tool keeps your exact wording and divides it at readable breaks so you don’t have to count characters as you write.',
					'If a split lands in an awkward spot, edit the source text or add a line break where you want the next post to start. Turn on numbering if you want part labels; those digits come out of each post’s character limit.'
				]
			},
			{
				title: 'Splitting a draft doesn’t guarantee automatic thread publishing',
				paragraphs: [
					'Read the parts in order so links stay with their context and the opening post makes sense if someone never expands the rest. Copy individual posts or the whole thread when it reads right.',
					'Choosing a network here sets its character limit for splitting. Automatic thread publishing still depends on what that network and your connected account allow.'
				]
			}
		],
		questions: [
			{
				question: 'Does the thread splitter rewrite my text?',
				answer:
					'No. It splits your words at readable breaks. Edit the source draft to move where a post breaks.'
			},
			{
				question: 'Does numbering count toward the character limit?',
				answer: 'Yes. With numbering on, the splitter reserves room for each part label.'
			},
			{
				question: 'Can I schedule the thread in OpenPost?',
				answer:
					'Yes. Click Schedule this thread to send these exact parts to OpenPost, sign in, and pick supported networks and a time.'
			}
		]
	},
	'linkedin-text-formatter': {
		title: 'LinkedIn text formatter',
		description: 'Tidy your LinkedIn post before you share it.',
		privacy: 'Your text stays in your browser until you continue in OpenPost.',
		steps: [
			'Paste your LinkedIn draft.',
			'Pick a paragraph length and tidy bullet lists.',
			'Check the preview and copy the text.'
		],
		sections: [
			{
				title: 'Plain text spacing stays readable and searchable on LinkedIn',
				paragraphs: [
					'This formatter breaks dense blocks into shorter paragraphs and makes bullet lists consistent without fake Unicode bold or italic characters. Because it outputs ordinary plain text, screen readers, search, and copy-paste still work properly.'
				]
			},
			{
				title: 'Visible lines before “see more” change by screen size',
				paragraphs: [
					'Put the main point in the opening paragraph so readers know why to expand the post. LinkedIn changes where it truncates posts across phones, desktops, and attached media, so avoid formatting around an exact line count.',
					'Review the final text once more for length before pasting it into LinkedIn or scheduling it with an image or document.'
				]
			}
		],
		questions: [
			{
				question: 'Does this add bold or italic text?',
				answer:
					'No. It adjusts paragraph spacing and bullet lists while keeping your post in plain, readable text.'
			},
			{
				question: 'Does it rewrite my wording?',
				answer: 'No. Your words stay the same; only spacing and list markers change.'
			},
			{
				question: 'Is the LinkedIn formatter free?',
				answer: 'Yes. Format and copy your post without an account.'
			}
		]
	},
	'utm-link-builder': {
		title: 'UTM link builder',
		description: 'Tag a link. Know which campaign brought people to your site.',
		privacy: 'Links are built in your browser.',
		steps: [
			'Paste the URL you want to share.',
			'Fill in source, medium, and campaign.',
			'Copy the tagged URL.'
		],
		sections: [
			{
				title: 'UTM tags tell your website analytics where a visit came from',
				paragraphs: [
					'The destination page stays the same; the query parameters let your analytics tool separate a LinkedIn post from an Instagram bio link or a newsletter. This tool only builds the URL, while your own analytics records visits.',
					'Use source for the site (linkedin, newsletter), medium for the traffic type (social, email), and campaign for the promotion (fall-launch). Fill in content or term only when you need to tell two links or keywords apart.'
				]
			},
			{
				title: 'Consistent lowercase tags keep reports clean and private',
				paragraphs: [
					'Pick one convention, such as lowercase words with hyphens, and stick to it. Analytics tools often split fall-launch and Fall Launch into separate rows.',
					'Anyone who receives the link can read its UTM parameters, so leave out customer names, emails, and other private data. Open the finished URL once to verify it loads before sharing.'
				]
			}
		],
		questions: [
			{
				question: 'Does this shorten my URL?',
				answer: 'No. It appends UTM parameters to your original URL so it opens the same page.'
			},
			{
				question: 'Does OpenPost track clicks here?',
				answer:
					'No. Links are built locally in your browser. Use your website analytics tool to read the UTM tags.'
			},
			{
				question: 'Can I paste a link that already has UTM tags?',
				answer:
					'Yes. The builder updates the required fields with your new values. Check the output if the original URL already had optional tags.'
			}
		]
	},
	'best-time-to-post-calculator': {
		title: 'Timezone posting planner',
		description: 'Plan posts around your audience’s day, wherever you are.',
		privacy: 'Your plan stays in your browser.',
		steps: [
			'Pick your audience’s timezone and active hours.',
			'Choose posting days and weekly volume.',
			'Copy the times or download the calendar file.'
		],
		sections: [
			{
				title: 'This planner builds a schedule from your hours, without guessing engagement',
				paragraphs: [
					'There is no universal best time to post. This tool doesn’t connect to your social accounts, inspect your followers, or use industry averages to promise better reach.',
					'It turns the timezone, hours, days, and post count you pick into a repeatable weekly slot list. Start with hours your audience is awake, then adjust using what your own network analytics show.'
				]
			},
			{
				title: 'Check daylight saving shifts and remember the calendar file won’t publish',
				paragraphs: [
					'Daylight saving changes move the offset between countries during the year, so double-check the converted times in your calendar app after importing.',
					'The downloaded calendar file adds planning reminders alongside your regular schedule. It doesn’t publish social posts on its own.'
				]
			}
		],
		questions: [
			{
				question: 'Are these times based on my followers?',
				answer:
					'No. The planner calculates slots from the timezone, hours, and days you enter without reading any social account.'
			},
			{
				question: 'Does importing the calendar file schedule my posts?',
				answer:
					'No. It creates planning events only. Queue the actual posts in your scheduling tool.'
			},
			{
				question: 'Can I plan for an audience in another country?',
				answer:
					'Yes. Pick their timezone and check the converted dates and times in your local view.'
			}
		]
	},
	'fediverse-handle-checker': {
		title: 'Social handle checker',
		description: 'Check a Bluesky or Mastodon handle before you share it.',
		privacy:
			'Format checks stay in your browser. Optional live checks contact the account server or Bluesky API.',
		steps: [
			'Paste a Bluesky or Mastodon handle.',
			'Review the detected handle type and format.',
			'Run the optional live check if needed.'
		],
		sections: [
			{
				title: 'Format checks stay local while live checks contact the server',
				paragraphs: [
					'Bluesky handles look like domain names, and Mastodon addresses include both a username and a server. The local check catches missing parts and obvious typos without sending any network request.',
					'The optional live check queries the public Bluesky API or Mastodon server from your browser, which means that server can see your IP address. A failed live check doesn’t prove the handle is wrong, since servers go offline, stay private, or block browser requests.'
				]
			},
			{
				title: 'Open the live profile to verify ownership before sharing',
				paragraphs: [
					'A valid handle format doesn’t prove who owns the account or whether a username is free to register. Click through to the public profile before putting a handle on a launch post or footer.'
				]
			}
		],
		questions: [
			{
				question: 'Does this reserve or register a handle?',
				answer:
					'No. It checks syntax and optionally queries public lookup endpoints. It can’t register a username or prove ownership.'
			},
			{
				question: 'Why did a real handle fail the live check?',
				answer:
					'Some servers block browser requests or go offline temporarily. Open the profile URL directly to be sure.'
			},
			{
				question: 'Does the live check run automatically?',
				answer: 'No. Format checks run locally, and a live lookup happens only when you trigger it.'
			}
		]
	},
	'post-preview-generator': {
		title: 'Social post preview',
		description: 'See your post before you share it.',
		privacy:
			'Text and local files stay in your browser until you continue in OpenPost. Public media URLs load from their own hosts.',
		steps: [
			'Pick a network and write your post.',
			'Add images, video, or another supported format.',
			'Check phone and desktop views, then adjust.'
		],
		sections: [
			{
				title: 'Check copy, media, and format together before scheduling',
				paragraphs: [
					'A caption that looks tidy in a notes app often feels long next to an image, and small thumbnails hide detail. Switch networks to preview posts, threads, Stories, videos, documents, polls, and link cards in the options each network supports.',
					'Check the preview at a narrow phone width too, keeping key text away from image edges where apps crop or overlay buttons.'
				]
			},
			{
				title: 'Previews approximate live apps without publishing anything',
				paragraphs: [
					'This tool renders a close mock of each network, while the live apps still control final cropping, truncation, and link cards. A clean preview doesn’t guarantee publishing eligibility on your account.',
					'Local files stay on your device. If you paste a public image or video URL, your browser fetches it from that host to display it.'
				]
			}
		],
		questions: [
			{
				question: 'Will the published post look identical to the preview?',
				answer:
					'Close, with caveats. Each network controls final cropping, line wrapping, and link cards across its apps.'
			},
			{
				question: 'Can I preview a post without an account?',
				answer: 'Yes. Write copy and attach local files here with no sign-in.'
			},
			{
				question: 'Does this tool publish to my social accounts?',
				answer: 'No. It previews drafts only; nothing goes live until you publish it yourself.'
			}
		]
	},
	'social-media-image-editor': {
		title: 'Free social media image editor',
		description: 'Make a post, carousel, or thumbnail. Download it without a watermark.',
		privacy: 'Local designs stay on your device unless you save them to OpenPost.',
		steps: [
			'Open the editor and pick a size or template.',
			'Add photos, text, and brand colors.',
			'Download PNG, JPEG, or WebP.'
		],
		sections: [
			{
				title: 'Build reusable single graphics and multi-page carousels in the browser',
				paragraphs: [
					'Start from a template, a photo, or a blank canvas to make announcements, Story slides, video thumbnails, or multi-page carousels. Your layers stay editable, so you can swap a date, price, or screenshot next week without starting over.',
					'Arrange pages in order before exporting, and check text legibility at phone size.'
				]
			},
			{
				title: 'Export PNG, JPEG, or WebP with no watermark and keep local backups',
				paragraphs: [
					'Pick PNG for crisp text and transparency, JPEG for photos, or WebP for smaller web files, and check that your target network accepts the format.',
					'Exports carry no watermark, and local designs stay in browser storage unless you save them to OpenPost. Download finished copies of work you care about, because clearing browser data removes local projects.'
				]
			}
		],
		questions: [
			{
				question: 'Is there a watermark or signup requirement?',
				answer: 'No. Design and export for free with no account and no watermark.'
			},
			{
				question: 'Can I make a multi-page carousel?',
				answer: 'Yes. Add pages, reorder them, and export them in sequence.'
			},
			{
				question: 'Does the image editor work on mobile?',
				answer:
					'Yes, it runs in desktop and mobile browsers. Large canvases perform best on devices with plenty of memory.'
			}
		]
	},
	'social-media-video-editor': {
		title: 'Free social media video editor',
		description: 'Cut your clips, add captions, and export. No watermark.',
		privacy: 'Local projects and exports stay in the folder you choose.',
		steps: [
			'Open the editor and import or record clips.',
			'Trim footage, add captions, and set the frame.',
			'Export the video to your device.'
		],
		sections: [
			{
				title: 'Record, trim, and caption clips in desktop Chrome or Edge',
				paragraphs: [
					'Record your screen, camera, or microphone, or drop in local footage to cut pauses and mistakes. Use Quick trim for fast cuts, or the full Video Editor for multiple tracks, captions, transitions, color adjustments, and audio.',
					'Switch between portrait, square, feed portrait, and landscape frames to fit each network. The editor is in beta, and current desktop Chrome or Edge gives you full editing and export support.'
				]
			},
			{
				title: 'Keep your project folder alongside the exported video',
				paragraphs: [
					'Your export is the finished file you upload, while the saved project lets you come back later to fix a caption or cut a different version for another network.',
					'Recordings, projects, and exports stay in the local folder you pick. Export options depend on your browser and device, and each network still enforces its own file limits, so check sound and captions before uploading.'
				]
			}
		],
		questions: [
			{
				question: 'Can I export video without a watermark?',
				answer: 'Yes. Exporting is free with no account and no watermark.'
			},
			{
				question: 'Which browser works best?',
				answer:
					'Use current desktop Chrome or Edge for full editing and export. Mobile browsers support capture and project setup, while editing and export vary by device.'
			},
			{
				question: 'Can I record my screen and camera?',
				answer:
					'Yes. Where your browser supports it, you can record screen, camera, and microphone after granting permission.'
			}
		]
	}
} satisfies Partial<Record<MarketingToolSlug, ToolArticle>>;

// SAFETY: The extension catalogue includes exactly one entry for each supported extension slug.
const extensionArticles = Object.fromEntries<ToolArticle>(
	browserExtensions.map((extension) => [
		extension.slug,
		{
			title: extension.name,
			description: extension.description,
			privacy: extension.privacy,
			steps: extension.setup,
			sections: extension.benefits.map((benefit) => ({
				title: benefit.title,
				paragraphs: [benefit.text]
			})),
			questions: []
		}
	])
) as Record<'youtube-localizer' | 'feed-limiter', ToolArticle>;

export const toolArticles = Object.assign(
	extensionArticles,
	{},
	previewArticles,
	mediaArticles,
	authoredArticles
) satisfies Record<MarketingToolSlug, ToolArticle>;
