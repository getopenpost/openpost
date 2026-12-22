import { planCatalog, purchaseTerms, selfHostedDeployment } from '@openpost/plan-catalog';
import { browserExtensions, mediaTools, previewTools } from '@openpost/social-images';
import { PLATFORM_LIMITS, X_PREMIUM_CHAR_LIMIT } from '@openpost/platform-text';
import publicClaimManifest from '../../../../config/provider-certification/public-claims.json';

type PublicProviderClaim = {
	subject: {
		provider: string;
		output_profile: string;
	};
};

export const appUrl = 'https://app.openpo.st';
export const managedSignupUrl = `${appUrl}/register?plan=founder&billing_period=monthly`;
export const billingSettingsUrl = `${appUrl}/settings?tab=billing#billing`;
export const userDocsUrl = 'https://openpo.st/docs/guides/quickstart';
export const selfHostingDocsUrl = 'https://openpo.st/docs/self-hosting/';
export const developerDocsUrl =
	'https://github.com/getopenpost/openpost/blob/main/docs/development/index.md';
export const agentPublishingDocsUrl = 'https://openpo.st/docs/automate';
export const docsUrl = userDocsUrl;
export const githubUrl = 'https://github.com/getopenpost/openpost';
export const siteUrl = 'https://openpo.st';
export const discordCommunityUrl = 'https://discord.com/invite/u2QwukmY4W';
export const supportEmail = 'openpost@rgo.pt';
export const supportMailUrl = `mailto:${supportEmail}`;
export const demoVideoUrl = 'https://www.youtube.com/watch?v=eiwOnwxanTQ';

type NavigationSurface = 'primary' | 'resources' | 'mobile' | 'footer';
type ResourceGroup = 'Learn' | 'OpenPost';
type FooterGroup = 'Product' | 'Resources' | 'More';
type MarketingNavigationItem = {
	label: string;
	href: string;
	group?: ResourceGroup;
	footerGroup: FooterGroup;
	surfaces: readonly NavigationSurface[];
};
const navigationRegistry: readonly MarketingNavigationItem[] = [
	{
		label: 'Features',
		href: '/#features',
		footerGroup: 'Product',
		surfaces: ['primary', 'mobile', 'footer']
	},
	{
		label: 'Channels',
		href: '/platforms',
		footerGroup: 'Product',
		surfaces: ['primary', 'mobile', 'footer']
	},
	{
		label: 'Free tools',
		href: '/tools',
		footerGroup: 'Product',
		surfaces: ['primary', 'mobile', 'footer']
	},
	{
		label: 'Pricing',
		href: '/pricing',
		footerGroup: 'Product',
		surfaces: ['primary', 'mobile', 'footer']
	},
	{
		label: 'Image editor',
		href: '/tools/social-media-image-editor',
		footerGroup: 'Product',
		surfaces: ['footer']
	},
	{
		label: 'Workflows',
		href: 'https://openpo.st/docs/workflows',
		footerGroup: 'Product',
		surfaces: ['footer']
	},
	{
		label: 'Video editor',
		href: '/tools/social-media-video-editor',
		footerGroup: 'Product',
		surfaces: ['footer']
	},
	{
		label: 'Help centre',
		href: docsUrl,
		group: 'Learn',
		footerGroup: 'Resources',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{
		label: 'Guides & comparisons',
		href: '/guides',
		group: 'Learn',
		footerGroup: 'Resources',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{
		label: 'Comparisons',
		href: '/comparisons',
		group: 'Learn',
		footerGroup: 'Resources',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{
		label: 'FAQ',
		href: '/faq',
		group: 'Learn',
		footerGroup: 'Resources',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{
		label: 'Changelog',
		href: '/changelog',
		group: 'Learn',
		footerGroup: 'Resources',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{
		label: 'For agencies',
		href: '/agencies',
		group: 'OpenPost',
		footerGroup: 'Resources',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{
		label: 'Contact',
		href: '/contact',
		group: 'OpenPost',
		footerGroup: 'Resources',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{
		label: 'About',
		href: '/about',
		group: 'OpenPost',
		footerGroup: 'More',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{
		label: 'Security',
		href: '/security',
		group: 'OpenPost',
		footerGroup: 'More',
		surfaces: ['resources', 'mobile', 'footer']
	},
	{ label: 'Your data', href: '/trust', footerGroup: 'More', surfaces: ['footer'] },
	{
		label: 'Discord community',
		href: discordCommunityUrl,
		footerGroup: 'More',
		surfaces: ['footer']
	},
	{ label: 'GitHub source', href: githubUrl, footerGroup: 'More', surfaces: ['footer'] },
	{
		label: 'YouTube',
		href: 'https://www.youtube.com/@GetOpenPost',
		footerGroup: 'More',
		surfaces: ['footer']
	},
	{ label: 'X', href: 'https://x.com/GetOpenPost', footerGroup: 'More', surfaces: ['footer'] },
	{
		label: 'Bluesky',
		href: 'https://bsky.app/profile/openpo.st',
		footerGroup: 'More',
		surfaces: ['footer']
	},
	{
		label: 'Self-hosting guide',
		href: selfHostingDocsUrl,
		footerGroup: 'More',
		surfaces: ['footer']
	}
];
const navigationFor = (surface: NavigationSurface) =>
	navigationRegistry.filter((item) => item.surfaces.includes(surface));
export const marketingNavigation = {
	primary: navigationFor('primary'),
	resourceGroups: (['Learn', 'OpenPost'] as const).map((label) => ({
		label,
		items: navigationRegistry.filter(
			(item) => item.group === label && item.surfaces.includes('resources')
		)
	})),
	mobile: navigationFor('mobile'),
	// The footer shows each destination once. Community and social accounts get their own
	// icon row, and /trust lives in the legal bar, so they leave the "More" text column.
	footerGroups: (
		[
			['Product', 'Product'],
			['Resources', 'Resources'],
			['Company', 'More'],
			['Community', 'More']
		] as const
	).map(([title, source]) => ({
		title,
		links: navigationRegistry.filter((item) => {
			if (item.footerGroup !== source || !item.surfaces.includes('footer')) return false;
			if (item.href === '/trust') return false;
			const community = !item.href.startsWith('/') && item.href !== selfHostingDocsUrl;
			return title === 'Community' ? community : title !== 'Company' || !community;
		})
	}))
} as const;

export const selfHostedDeploymentSummary = {
	softwareFee: `$${selfHostedDeployment.software_fee_usd}`,
	docsUrl: selfHostedDeployment.documentation_url,
	productionChecklistUrl: selfHostedDeployment.production_checklist_url,
	sourceUrl: selfHostedDeployment.source_url
} as const;

const dueToday = `$${purchaseTerms.due_today_usd.toLocaleString('en-US')}`;
const managedCardRequirement = purchaseTerms.card_required
	? 'A card is required'
	: 'No card is required';
export const managedPaymentExpectation = purchaseTerms.card_required
	? `${dueToday} is due today. A card is required at checkout.`
	: `${dueToday} is due today. No card is required at checkout.`;
const managedAccessSummary = `Start with a ${purchaseTerms.trial_days}-day free trial. ${managedCardRequirement}, and you can cancel before the first charge.`;
export const managedTrialNote = `${purchaseTerms.trial_days} days free. ${dueToday} today. ${purchaseTerms.card_required ? 'Card required.' : 'No card required.'}`;

const formatUSD = (value: number) => `$${value.toLocaleString('en-US')}`;
const formatLimit = (count: number, singular: string, plural = `${singular}s`) =>
	`${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`;

export const plans = planCatalog.plans.map((plan) => ({
	id: plan.id,
	name: plan.name,
	price: formatUSD(plan.monthly_price_usd),
	annualPrice: formatUSD(plan.annual_price_usd),
	description: plan.description,
	bestFor: plan.best_for,
	workspaces: plan.limits.workspaces.toLocaleString('en-US'),
	accounts: plan.limits.social_accounts.toLocaleString('en-US'),
	posts: plan.limits.scheduled_posts_monthly.toLocaleString('en-US'),
	storage: `${plan.limits.media_bytes_stored / 1_000_000_000} GB`,
	seats: plan.limits.team_members.toLocaleString('en-US'),
	limits: [
		formatLimit(plan.limits.workspaces, 'workspace'),
		formatLimit(plan.limits.social_accounts, 'social account'),
		`${plan.limits.scheduled_posts_monthly.toLocaleString('en-US')} scheduled posts/month`,
		`${plan.limits.media_bytes_stored / 1_000_000_000} GB media`,
		plan.limits.team_members === 1
			? '1 seat'
			: `${plan.limits.team_members.toLocaleString('en-US')} included seats`
	],
	featured: plan.featured
}));

// Capability claim sources — start
// Marketing text limits come from PLATFORM_LIMITS (@openpost/platform-text,
// guarded by packages/platform-text/conformance/fixtures.json). The tiered
// values below have no platform-text owner; each cites the enforcing server
// owner and the provider documentation. Reviewed 2026-10-18.
// Enforced by the LinkedIn thread capability (TextLimit: 1250 in
// apps/server/internal/capabilities/capabilities.go).
const LINKEDIN_COMMENT_LIMIT = 1250;
// Enforced by the TikTok photo-post capability (TextLimit: 4000 in
// apps/server/internal/capabilities/capabilities.go); see
// https://developers.tiktok.com/docs/en/content-posting-api-media-transfer-guide
const TIKTOK_PHOTO_CHAR_LIMIT = 4000;
// Enforced by the Telegram media/video capabilities (TextLimit: 1024 in
// apps/server/internal/capabilities/capabilities.go); see
// https://core.telegram.org/bots/api#sending-files
export const TELEGRAM_CAPTION_LIMIT = 1024;
// Enforced by apps/server/internal/providerlimits/x.go for media_category=tweet_video;
// see https://docs.x.com/x-api/media/introduction and
// https://docs.x.com/x-api/media/quickstart/best-practices (verified there 2026-09-26).
const X_VIDEO_STANDARD = { minutes: 20, gib: 8 } as const;
const X_VIDEO_PREMIUM = { minutes: 125, gib: 16 } as const;
// Capability claim sources — end

export const selfHostedTag: string = 'Snap approval required';

const platformImplementations = [
	{
		slug: 'x',
		name: 'X',
		short: 'x',
		tag: 'Posts, threads, media',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Draft, preview, and schedule X posts, links, media, and reply threads. OpenPost checks the limit for each connected account.',
		heroTitle: 'Build an X reply chain with the right limit for each account',
		preview: {
			label: 'Reply chain',
			headline: 'Three connected posts',
			body: 'Each part is reviewed and scheduled as its own X post.',
			detail: `${PLATFORM_LIMITS.x.charLimit} standard · up to ${X_PREMIUM_CHAR_LIMIT.toLocaleString('en-US')} subscribed`,
			chips: ['Post 1', 'Reply 2', 'Reply 3']
		},
		accountRequirement:
			'An X developer app with OAuth 2.0 user authentication and read and write access.',
		auth: 'OAuth 2.0',
		setup: [
			'Set up OAuth 2.0 user authentication as a Web App with read and write access in the X developer portal.',
			'Configure the X OAuth 2.0 client ID, secret, and the exact OpenPost callback URL.',
			'Connect the X account from Social accounts, then publish a small test post.'
		],
		formats: [
			{
				name: 'Post, thread, or link',
				text: `${PLATFORM_LIMITS.x.charLimit} standard · up to ${X_PREMIUM_CHAR_LIMIT.toLocaleString('en-US')} subscribed`,
				media: 'Text only'
			},
			{
				name: 'Image post',
				text: `${PLATFORM_LIMITS.x.charLimit} standard · up to ${X_PREMIUM_CHAR_LIMIT.toLocaleString('en-US')} subscribed`,
				media: '1-4 JPEG, PNG, WebP, or GIF images'
			},
			{
				name: 'Video',
				text: `${PLATFORM_LIMITS.x.charLimit} standard · up to ${X_PREMIUM_CHAR_LIMIT.toLocaleString('en-US')} subscribed`,
				media: '1 MP4 or QuickTime video'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.x.charLimit} weighted characters for standard accounts`,
			`Up to ${X_PREMIUM_CHAR_LIMIT.toLocaleString('en-US')} weighted characters for verified Basic, Premium, or Premium+ accounts`,
			`Video: ${X_VIDEO_STANDARD.minutes} minutes and ${X_VIDEO_STANDARD.gib} GiB standard; up to ${X_VIDEO_PREMIUM.minutes} minutes and ${X_VIDEO_PREMIUM.gib} GiB subscribed`,
			PLATFORM_LIMITS.x.media,
			'Your X API plan and limits still apply'
		],
		limitations: [
			'OpenPost uses standard limits when X cannot verify a connected account subscription tier.',
			'Polls, quote posts, and other format settings remain subject to the account API tier.'
		],
		verification: 'Check OAuth, account limits, and each post type you plan to use.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'mastodon',
		name: 'Mastodon',
		short: 'mastodon',
		tag: 'Custom servers, posts, threads',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Connect a public Mastodon server, then schedule posts, media, links, and reply threads.',
		heroTitle: 'Publish to the Mastodon server your community already uses',
		preview: {
			label: 'mastodon.social',
			headline: 'Public post with a content warning option',
			body: 'Each account keeps its visibility, language, sensitive media, and server rules.',
			detail: `${PLATFORM_LIMITS.mastodon.charLimit} characters by default`,
			chips: ['Public', 'English', 'Instance-aware']
		},
		accountRequirement: 'An account on a public HTTPS Mastodon instance that allows app access.',
		auth: 'OAuth 2.0 per instance',
		setup: [
			'Choose Mastodon in Social accounts and enter the public server address.',
			'Approve the dynamically registered or operator-configured app on that server.',
			'Confirm the instance-specific text and media rules before scheduling.'
		],
		formats: [
			{
				name: 'Post, thread, or link',
				text: `${PLATFORM_LIMITS.mastodon.charLimit} characters by default`,
				media: 'Text only'
			},
			{
				name: 'Media post',
				text: `${PLATFORM_LIMITS.mastodon.charLimit} characters by default`,
				media: 'Up to 4 images, GIFs, or MP4 attachments'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.mastodon.charLimit} characters by default`,
			PLATFORM_LIMITS.mastodon.media,
			'Reply threads and OpenPost scheduling',
			'Instance rules can override the defaults'
		],
		limitations: [
			'Character, attachment, and video limits can differ by server.',
			'Custom instances must be public HTTPS and allow app registration.',
			'One adapter registration is maintained per Mastodon instance.'
		],
		verification:
			'Check the server rules and publish one media test before you rely on a new server.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'pixelfed',
		name: 'Pixelfed',
		short: 'pixelfed',
		tag: 'Photos, albums, alt text',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Connect a public Pixelfed instance, then schedule photo posts and albums with captions and alt text.',
		heroTitle: 'Publish photos where your Fediverse audience already follows you',
		preview: {
			label: 'pixelfed.social',
			headline: 'A photo post with alt text',
			body: 'Each account keeps its visibility, language, sensitive media, and server rules.',
			detail: 'Up to 4 photos by default',
			chips: ['Public', 'Alt text', 'Instance-aware']
		},
		accountRequirement: 'An account on a public HTTPS Pixelfed instance that allows app access.',
		auth: 'OAuth 2.0 per instance',
		setup: [
			'Choose Pixelfed in Social accounts and enter the public server address.',
			'Approve the dynamically registered or operator-configured app on that server.',
			'Confirm the instance-specific photo and album rules before scheduling.'
		],
		formats: [
			{
				name: 'Photo post',
				text: `${PLATFORM_LIMITS.pixelfed.charLimit} characters by default`,
				media: '1-4 JPEG, PNG, or WebP photos'
			},
			{
				name: 'Album',
				text: `${PLATFORM_LIMITS.pixelfed.charLimit} characters by default`,
				media: '2-4 photos with per-image alt text'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.pixelfed.charLimit} characters by default`,
			PLATFORM_LIMITS.pixelfed.media,
			'Photo-first: video support depends on the instance',
			'Instance rules can override the defaults'
		],
		limitations: [
			'Photo and album limits can differ by server.',
			'Custom instances must be public HTTPS and allow app registration.',
			'Quote posts and interaction policies are not advertised for Pixelfed accounts.'
		],
		verification:
			'Check the server rules and publish one photo test before you rely on a new server.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'peertube',
		name: 'PeerTube',
		short: 'peertube',
		tag: 'Channels, video uploads',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Connect a PeerTube account, pick a channel, then publish videos with titles, descriptions, and captions.',
		heroTitle: 'Publish videos to the channel your audience subscribes to',
		preview: {
			label: 'Channel video',
			headline: 'A video with title and description',
			body: 'Each upload targets one channel and reports transcoding before delivery.',
			detail: 'One video per post',
			chips: ['Channel', 'Captions', 'Processing state']
		},
		accountRequirement: 'A PeerTube account with at least one channel on a reachable instance.',
		auth: 'Instance username and password',
		setup: [
			'Choose PeerTube in Social accounts and enter the instance address, username, and password.',
			'Pick the channel to connect when the account owns several.',
			'Upload a short test video and follow its processing state.'
		],
		formats: [
			{
				name: 'Video',
				text: 'Title required, description optional',
				media: 'One MP4, QuickTime, WebM, or Matroska video'
			}
		],
		limits: [
			'A title and channel are required for every upload',
			PLATFORM_LIMITS.peertube.media,
			'Instance quota and transcoding policy apply',
			'Thumbnails and caption files are applied after upload'
		],
		limitations: [
			'Uploads wait for instance transcoding before delivery is reported.',
			'Password-protected videos need their password in OpenPost for inbox reads.',
			'One adapter registration is maintained per PeerTube instance.'
		],
		verification: 'Upload one test video and confirm it finishes transcoding before scheduling.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'lemmy',
		name: 'Lemmy',
		short: 'lemmy',
		tag: 'Communities, discussions, links',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Connect a Lemmy account, choose a community, then publish discussions and links with replies from one inbox.',
		heroTitle: 'Write for each Lemmy community and follow its replies',
		preview: {
			label: 'Community post',
			headline: 'A discussion with title and body',
			body: 'Each variant targets one community with its own title, body, and validation.',
			detail: 'Community and title required',
			chips: ['Community', 'Replies', 'Moderation-aware']
		},
		accountRequirement: 'A Lemmy account on a reachable instance (0.19 series).',
		auth: 'Instance username and password',
		setup: [
			'Choose Lemmy in Social accounts and enter the home instance address, username, and password.',
			'Search for a community or paste its address, then review its rules next to the editor.',
			'Publish a test discussion and read its replies from the inbox.'
		],
		formats: [
			{
				name: 'Discussion',
				text: 'Title required, Markdown body',
				media: 'Text only'
			},
			{
				name: 'Link or image post',
				text: 'Title required',
				media: 'One link or one uploaded image'
			}
		],
		limits: [
			'A community and title are required for every post',
			PLATFORM_LIMITS.lemmy.media,
			'Communities can restrict posting to moderators',
			'A post with an unresolved community cannot be scheduled'
		],
		limitations: [
			'Publishing uses the Lemmy v3 API; 1.x instances on API v4 are refused explicitly.',
			'Remote visibility depends on federation and instance moderation.',
			'Removed remote posts are reported, never reposted automatically.'
		],
		verification: 'Post one test discussion and confirm it is visible in the target community.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'piefed',
		name: 'PieFed',
		short: 'piefed',
		tag: 'Communities, discussions, links',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Connect a PieFed account, choose a community, then publish discussions and links through its native API.',
		heroTitle: 'Publish to PieFed communities through their native API',
		preview: {
			label: 'Community post',
			headline: 'A discussion with title and body',
			body: 'Each variant targets one community with its own title, body, and validation.',
			detail: 'Community and title required',
			chips: ['Community', 'Replies', 'Native API']
		},
		accountRequirement: 'A PieFed account on a reachable instance.',
		auth: 'Instance username and password',
		setup: [
			'Choose PieFed in Social accounts and enter the home instance address, username, and password.',
			'Search for a community or paste its address, then review its rules next to the editor.',
			'Publish a test discussion and read its replies from the inbox.'
		],
		formats: [
			{
				name: 'Discussion',
				text: 'Title required, Markdown body',
				media: 'Text only'
			},
			{
				name: 'Link or image post',
				text: 'Title required',
				media: 'One link or one uploaded image'
			}
		],
		limits: [
			'A community and title are required for every post',
			PLATFORM_LIMITS.piefed.media,
			'Communities can restrict posting to moderators',
			'A post with an unresolved community cannot be scheduled'
		],
		limitations: [
			'Publishing uses the native PieFed alpha API through its own adapter.',
			'Remote visibility depends on federation and instance moderation.',
			'Removed remote posts are reported, never reposted automatically.'
		],
		verification: 'Post one test discussion and confirm it is visible in the target community.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'bluesky',
		name: 'Bluesky',
		short: 'bluesky',
		tag: 'Posts, threads, images, video',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Connect with a handle and app password, then schedule posts, links, media, and reply threads.',
		heroTitle: 'Keep a Bluesky post concise with rich links and threads',
		preview: {
			label: '@openpo.st',
			headline: 'A short post with a rich link card',
			body: 'Rich text, link cards, replies, labels, and media use Bluesky’s AT Protocol format.',
			detail: `${PLATFORM_LIMITS.bluesky.charLimit} characters`,
			chips: ['Rich text', 'Link card', 'AT Protocol']
		},
		accountRequirement: 'A Bluesky handle and a dedicated app password.',
		auth: 'Handle and app password',
		setup: [
			'Create an app password in Bluesky account settings.',
			'Connect with your handle and that app password, not your main password.',
			'Publish a test if you plan to use video or rich links.'
		],
		formats: [
			{
				name: 'Post, thread, or link',
				text: `${PLATFORM_LIMITS.bluesky.charLimit} characters`,
				media: 'Text or a rich link card'
			},
			{
				name: 'Image post',
				text: `${PLATFORM_LIMITS.bluesky.charLimit} characters`,
				media: '1-4 JPEG, PNG, or WebP images'
			},
			{
				name: 'Video',
				text: `${PLATFORM_LIMITS.bluesky.charLimit} characters`,
				media: '1 MP4 video, up to 100 MB'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.bluesky.charLimit} characters`,
			PLATFORM_LIMITS.bluesky.media,
			'AT Protocol replies',
			'Video cannot be mixed with images'
		],
		limitations: [
			'Video must be MP4 and cannot be combined with images.',
			'App passwords can be revoked independently from the main account password.',
			'Bluesky may need time to process a video after upload.'
		],
		verification:
			'Text and image posts work in OpenPost. Test video with the account before a scheduled campaign.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'linkedin',
		name: 'LinkedIn',
		short: 'linkedin',
		tag: 'Posts, documents, video',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Schedule LinkedIn posts, links, images, documents, videos, and comment-style thread continuations.',
		heroTitle: 'Turn a LinkedIn update into a document post or comment thread',
		preview: {
			label: 'Professional update',
			headline: 'Quarterly field guide.pdf',
			body: 'The document title, post text, and follow-up comments each have their own limit.',
			detail: `${PLATFORM_LIMITS.linkedin.charLimit.toLocaleString('en-US')} post · ${LINKEDIN_COMMENT_LIMIT.toLocaleString('en-US')} comment`,
			chips: ['PDF document', 'Comment child', 'Organization-ready']
		},
		accountRequirement:
			'A LinkedIn developer app with the publishing products and scopes your account needs.',
		auth: 'OAuth 2.0',
		setup: [
			'Configure the LinkedIn client ID, secret, and callback URL.',
			'Confirm the app has the publishing products and permissions you need.',
			'Connect the member or organization account and test each approved media type.'
		],
		formats: [
			{
				name: 'Post or link',
				text: `${PLATFORM_LIMITS.linkedin.charLimit.toLocaleString('en-US')} characters`,
				media: 'Text or a link card'
			},
			{
				name: 'Comment thread',
				text: `${LINKEDIN_COMMENT_LIMIT.toLocaleString('en-US')} characters per child`,
				media: 'Text only'
			},
			{
				name: 'Image, document, or video',
				text: `${PLATFORM_LIMITS.linkedin.charLimit.toLocaleString('en-US')} characters`,
				media: 'One image, PDF document, or video per account version'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.linkedin.charLimit} characters for posts`,
			`${LINKEDIN_COMMENT_LIMIT.toLocaleString('en-US')} characters for thread comments`,
			PLATFORM_LIMITS.linkedin.media,
			'Thread children publish as comments'
		],
		limitations: [
			'Publishing and comment permissions depend on LinkedIn products, scopes, and app review.',
			'Documents use the LinkedIn Documents API and require a title.',
			'Organization posting depends on the connected member role and granted access.'
		],
		verification:
			'OAuth success alone does not prove every publishing permission; test the formats your team will schedule.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'threads',
		name: 'Threads',
		short: 'threads',
		tag: 'Posts, replies, carousels',
		requiresProviderApproval: false,
		implementationDetail: 'Publishing is implemented',
		description:
			'Schedule text, image, video, carousel, and reply-thread posts for connected Threads accounts.',
		heroTitle: 'Arrange a Threads carousel and the replies that follow it',
		preview: {
			label: 'Carousel',
			headline: 'Four media items, one Threads post',
			body: 'Public image and video URLs are checked before Meta fetches the carousel.',
			detail: '2-20 public media items',
			chips: ['Image', 'Video', 'Reply chain']
		},
		accountRequirement: 'An approved Meta app and public HTTPS media hosting for media posts.',
		auth: 'Meta OAuth 2.0',
		setup: [
			'Configure the Threads app credentials and exact OAuth redirect URI.',
			'Make stored media reachable through a public HTTPS URL that Meta can fetch.',
			'Connect the account and test image, video, or carousel publishing from production-like hosting.'
		],
		formats: [
			{
				name: 'Post or reply thread',
				text: `${PLATFORM_LIMITS.threads.charLimit} characters`,
				media: 'Text only'
			},
			{
				name: 'Image or video',
				text: `${PLATFORM_LIMITS.threads.charLimit} characters`,
				media: 'One public HTTPS media item'
			},
			{
				name: 'Carousel',
				text: `${PLATFORM_LIMITS.threads.charLimit} characters`,
				media: '2-20 public HTTPS images or videos'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.threads.charLimit} characters (emoji count as UTF-8 bytes)`,
			PLATFORM_LIMITS.threads.media,
			'Reply chains',
			'Public media URL and approved Meta app access required'
		],
		limitations: [
			'Meta fetches media server-side; localhost, private URLs, and inaccessible object storage will fail.',
			'Video processing and account permissions can still fail after a successful OAuth connection.',
			'Local development needs a public tunnel for callbacks and media.'
		],
		verification:
			'Verify that Meta can fetch the exact production media URL before scheduling media-heavy work.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'facebook',
		name: 'Facebook Pages',
		short: 'facebook',
		tag: 'Pages, media, Stories',
		requiresProviderApproval: true,
		implementationDetail: 'Meta review and Page permissions still apply',
		description: 'OpenPost publishes text, photos, video, and Stories to selected Facebook Pages.',
		heroTitle: 'Prepare a Facebook Page post and its media together',
		preview: {
			label: 'Selected Page',
			headline: 'Feed post or Story',
			body: 'OpenPost checks the selected Page, post type, and public media link separately.',
			detail: 'Pages only',
			chips: ['Feed', 'Multi-photo', 'Story']
		},
		accountRequirement:
			'A Facebook Page, eligible Meta user, configured Meta app, and the required reviewed permissions.',
		auth: 'Meta OAuth 2.0 with Page selection',
		setup: [
			'Set up the Facebook app, permissions, and callback address.',
			'Connect through Meta and choose the Page OpenPost should publish to.',
			'Complete Meta review and test a live Page before you schedule real posts.'
		],
		formats: [
			{
				name: 'Page post or link',
				text: `${PLATFORM_LIMITS.facebook.charLimit.toLocaleString('en-US')} characters`,
				media: 'Text or a link card'
			},
			{
				name: 'Photo or multi-photo',
				text: `${PLATFORM_LIMITS.facebook.charLimit.toLocaleString('en-US')} characters`,
				media: '1 image or 2-10 public HTTPS photos'
			},
			{
				name: 'Video or Story',
				text: `${PLATFORM_LIMITS.facebook.charLimit.toLocaleString('en-US')} characters for video`,
				media: 'One public HTTPS video; Story accepts one image or video'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.facebook.charLimit.toLocaleString()} characters`,
			PLATFORM_LIMITS.facebook.media,
			'Multi-photo, Story, and video profiles',
			'App permissions and a live account test are required'
		],
		limitations: [
			'App review and Page permissions determine whether a Page and format work.',
			'Media must be available at a public HTTPS URL that Meta can fetch.',
			'This integration publishes to Pages, not personal Facebook profiles.'
		],
		verification:
			'Do not plan a launch around this integration until Page selection and every required format pass a live test.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'instagram',
		name: 'Instagram',
		short: 'instagram',
		tag: 'Feed, carousel, Story, Reel',
		requiresProviderApproval: true,
		implementationDetail: 'Business or Creator account and Meta review required',
		description: 'OpenPost publishes Instagram feed images, carousels, Stories, and Reels.',
		heroTitle: 'Choose the Instagram post type before you write the caption',
		preview: {
			label: 'Media-first',
			headline: 'Feed, carousel, Story, or Reel',
			body: 'The format you choose sets the media count, caption, and checks.',
			detail: 'No text-only posts',
			chips: ['1:1 Feed', '9:16 Story', '9:16 Reel']
		},
		accountRequirement: 'An Instagram Business or Creator account connected to a Facebook Page.',
		auth: 'Meta OAuth 2.0 with account selection',
		setup: [
			'Connect an eligible Instagram Business or Creator account to a Facebook Page.',
			'Set up the Instagram app, permissions, callback address, and public media address.',
			'Choose the Instagram account during sign-in and test each format with it.'
		],
		formats: [
			{
				name: 'Feed image',
				text: `${PLATFORM_LIMITS.instagram.charLimit.toLocaleString('en-US')} caption characters`,
				media: 'One public HTTPS image'
			},
			{
				name: 'Carousel',
				text: `${PLATFORM_LIMITS.instagram.charLimit.toLocaleString('en-US')} caption characters`,
				media: '2-10 public HTTPS images or videos'
			},
			{
				name: 'Story or Reel',
				text: `No Story caption; ${PLATFORM_LIMITS.instagram.charLimit.toLocaleString('en-US')} for Reel`,
				media: 'Public HTTPS media required'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.instagram.charLimit.toLocaleString()} caption characters`,
			PLATFORM_LIMITS.instagram.media,
			'Feed, carousel, Story, and Reel profiles',
			'Business or Creator accounts connected to a Facebook Page',
			'No text-only posts'
		],
		limitations: [
			'OpenPost does not support text-only Instagram posts.',
			'Media must be public HTTPS and meet Meta format rules.',
			'App access and each planned format still need a live account test.'
		],
		verification:
			'Test each planned format (feed, carousel, Story, and Reel) because one successful format does not prove the others.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'tiktok',
		name: 'TikTok',
		short: 'tiktok',
		tag: 'Video and photo posts',
		requiresProviderApproval: true,
		implementationDetail: 'App review and live test required',
		description: 'OpenPost supports TikTok video and photo posts, each with its own caption limit.',
		heroTitle: 'Build a TikTok video or photo post with the right caption limit',
		preview: {
			label: 'Two post types',
			headline: 'Video or 1-35 photos',
			body: 'Video and photo posts keep different captions, media rules, and app-review checks.',
			detail: `${PLATFORM_LIMITS.tiktok.charLimit.toLocaleString('en-US')} video · ${TIKTOK_PHOTO_CHAR_LIMIT.toLocaleString('en-US')} photo`,
			chips: ['9:16 video', 'Photo post', 'App review']
		},
		accountRequirement:
			'A TikTok developer app with Content Posting API access and approved Direct Post permissions.',
		auth: 'OAuth 2.0',
		setup: [
			'Set up the TikTok app, callback address, permissions, and posting access.',
			'Verify the public media URL prefix or domain in the TikTok developer console.',
			'Complete app review and test both video and photo posts with the real account.'
		],
		formats: [
			{
				name: 'Video',
				text: `${PLATFORM_LIMITS.tiktok.charLimit.toLocaleString('en-US')} caption characters`,
				media: 'One public HTTPS MP4 or QuickTime video'
			},
			{
				name: 'Photo post',
				text: `${TIKTOK_PHOTO_CHAR_LIMIT.toLocaleString('en-US')} caption characters`,
				media: '1-35 public HTTPS JPEG or WebP images'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.tiktok.charLimit.toLocaleString()} characters for video captions`,
			`${TIKTOK_PHOTO_CHAR_LIMIT.toLocaleString('en-US')} characters for photo-post captions`,
			PLATFORM_LIMITS.tiktok.media,
			'Photo posts support 1-35 JPEG or WebP images',
			'App review and a live test are required'
		],
		limitations: [
			'TikTok blocks publishing until the app passes review and a live post test.',
			'Pull-from-URL media must use a verified public HTTPS prefix or domain.',
			'Video and photo posts use different caption and media rules.'
		],
		verification:
			'Do not use it for real posts until TikTok approves the app and your posting test works.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'youtube',
		name: 'YouTube',
		short: 'youtube',
		tag: 'Shorts and long video',
		requiresProviderApproval: true,
		implementationDetail: 'App review required',
		description: 'OpenPost uploads Shorts and videos to a selected YouTube channel.',
		heroTitle: 'Schedule your YouTube video with its title, privacy, and channel details',
		preview: {
			label: 'Video upload',
			headline: 'Release walkthrough · 08:42',
			body: 'Title, description, privacy, thumbnail, playlist, and processing state stay with the upload.',
			detail: 'One video per account version',
			chips: ['Private by default', 'Thumbnail', 'Playlist']
		},
		accountRequirement:
			'A Google Cloud OAuth app with YouTube Data API v3 and an eligible YouTube channel.',
		auth: 'Google OAuth 2.0 with channel selection',
		setup: [
			'Enable YouTube Data API v3 and configure the Google OAuth app and callback URI.',
			'Request the required profile, channel-read, and upload scopes.',
			'Choose a channel during connection and test a real video upload.'
		],
		formats: [
			{
				name: 'Short',
				text: `Required title; up to ${PLATFORM_LIMITS.youtube.charLimit.toLocaleString('en-US')} description characters`,
				media: 'Exactly one short video'
			},
			{
				name: 'Video',
				text: `Required title; up to ${PLATFORM_LIMITS.youtube.charLimit.toLocaleString('en-US')} description characters`,
				media: 'Exactly one video, up to the long-video profile limit'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.youtube.charLimit.toLocaleString()} description characters`,
			PLATFORM_LIMITS.youtube.media,
			'Title required',
			'Unaudited Google projects can force uploads private'
		],
		limitations: [
			'Test the Google project with a live channel before you use it for real posts.',
			'Unaudited Google projects can force uploads to private visibility.',
			'Each account version accepts one video. OpenPost does not support text-only YouTube posts.'
		],
		verification:
			'Confirm upload, processing completion, thumbnail, playlist, and final privacy on the production channel.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'snapchat',
		name: 'Snapchat',
		short: 'snapchat',
		tag: selfHostedTag,
		requiresProviderApproval: true,
		implementationDetail: 'Self-hosted image Stories with an approved Snap app',
		description:
			'Schedule an image Story for a Snapchat Public Profile on your own OpenPost server.',
		heroTitle: 'Schedule Snapchat Stories on your own server',
		connectionGuide:
			'Snapchat Stories vanish in 24 hours and have no caption field. Self-hosted OpenPost schedules them once you bring a Public Profile and a Snap-approved Public Profile API app.',
		publishingGuide:
			'Upload one vertical 9:16 JPEG up to 8 MiB with text already on the image. Snap returns only a receipt, so check your profile after it posts.',
		preview: {
			label: 'Image Story',
			headline: 'A vertical image for a Public Profile',
			body: 'Put any text in the image before scheduling.',
			detail: 'One 9:16 JPEG up to 8 MiB',
			chips: ['JPEG', '9:16', 'Public Profile']
		},
		accountRequirement:
			'A Snapchat Public Profile and an app approved by Snap for the Public Profile API.',
		auth: 'Snapchat OAuth 2.0',
		setup: [
			'Get approval from Snap for the Public Profile API.',
			'Configure the approved app on your own OpenPost server.',
			'Sign in and select the Public Profile.'
		],
		formats: [{ name: 'Image Story', text: 'No separate caption', media: 'One vertical JPEG' }],
		limits: ['9:16 aspect ratio', '8 MiB maximum'],
		limitations: [
			'Available only on self-hosted instances with an approved app.',
			'Video, Spotlight, Saved Stories and analytics are unavailable.'
		],
		verification: 'Snap returns a receipt. Check the Story on the Public Profile.',
		docsUrl: 'https://openpo.st/docs/self-hosting/integrations/snapchat'
	},
	{
		slug: 'pinterest',
		name: 'Pinterest',
		short: 'pinterest',
		tag: 'Image and video Pins',
		requiresProviderApproval: true,
		implementationDetail: 'Publishing is implemented',
		description:
			'Schedule image, multi-image, and video Pins to a board on a connected Pinterest account.',
		heroTitle: 'Schedule Pinterest Pins with the link attached',
		connectionGuide:
			'A Pin can bring clicks for months after a feed post fades. Connect Pinterest in Accounts, or use Continue with Zernio when offered for single-image Pins without a developer app.',
		publishingGuide:
			'Choose a board you own or paste its ID, then add a title and link. Video and multi-image Pins need a direct Pinterest connection.',
		preview: {
			label: 'Pin',
			headline: 'One image Pin on a chosen board',
			body: 'Pick a board owned by the account, then add a title, description, and destination link.',
			detail: 'Image, up to 5 images, or one video',
			chips: ['Image', 'Video', 'Board']
		},
		accountRequirement: 'A Pinterest app with Standard access and the board and Pin scopes.',
		auth: 'Pinterest OAuth 2.0',
		setup: [
			'Create a Pinterest app and register the exact OAuth redirect URI.',
			'Request Standard access before serving accounts other than your own.',
			'Connect the account, choose a board, and publish one small image Pin.'
		],
		formats: [
			{
				name: 'Image Pin',
				text: `${PLATFORM_LIMITS.pinterest.charLimit} characters`,
				media: 'One image'
			},
			{
				name: 'Multi-image Pin',
				text: `${PLATFORM_LIMITS.pinterest.charLimit} characters`,
				media: 'Up to 5 images'
			},
			{
				name: 'Video Pin',
				text: `${PLATFORM_LIMITS.pinterest.charLimit} characters`,
				media: 'One MP4 video'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.pinterest.charLimit}-character descriptions`,
			PLATFORM_LIMITS.pinterest.media,
			'Every Pin needs a board owned by the connected account'
		],
		limitations: [
			'Trial access only creates Pins and boards visible to their creator.',
			'Pinterest can still reject media that does not meet its current requirements.'
		],
		verification:
			'Check the OpenPost result and the Pin on the chosen board after the first publish.',
		docsUrl: 'https://openpo.st/docs/self-hosting/integrations/pinterest'
	},
	{
		slug: 'googlebusiness',
		name: 'Google Business',
		short: 'googlebusiness',
		tag: 'Updates, events, offers, reviews',
		requiresProviderApproval: true,
		implementationDetail: 'Publishing and review replies are implemented',
		description:
			'Schedule updates, events, and offers to a Business Profile location, and answer its reviews from Inbox.',
		heroTitle: 'Keep your Google Business listing current',
		connectionGuide:
			'Shoppers on Google Maps see your Business Profile before your website. Connect Google, or use Continue with Zernio when offered for updates with one optional photo.',
		publishingGuide:
			'Verify the location first; Google reviews every post before publishing. Events, offers, and review replies need a direct Google Business connection.',
		preview: {
			label: 'Offer',
			headline: 'An offer with a coupon code and terms',
			body: 'Google reviews each post after you send it, so it stays pending until Google decides.',
			detail: "What's New, Event, or Offer",
			chips: ['Update', 'Event', 'Offer', 'Reviews']
		},
		accountRequirement:
			'A Google Cloud project with Business Profile API access and a verified location.',
		auth: 'Google OAuth 2.0 with location selection',
		setup: [
			'Enable the Business Profile APIs Google approved for your project.',
			'Create a web OAuth client with the exact redirect URI.',
			'Connect, pick a verified location, and publish a small update.'
		],
		formats: [
			{
				name: "What's New",
				text: `${PLATFORM_LIMITS.googlebusiness.charLimit.toLocaleString('en-US')} characters`,
				media: 'Optional JPEG or PNG image'
			},
			{
				name: 'Event',
				text: `${PLATFORM_LIMITS.googlebusiness.charLimit.toLocaleString('en-US')} characters plus a title and dates`,
				media: 'Optional JPEG or PNG image'
			},
			{
				name: 'Offer',
				text: `${PLATFORM_LIMITS.googlebusiness.charLimit.toLocaleString('en-US')} characters plus coupon, link, and terms`,
				media: 'Optional JPEG or PNG image'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.googlebusiness.charLimit.toLocaleString('en-US')} characters per post`,
			PLATFORM_LIMITS.googlebusiness.media,
			'Book, Order, Shop, Learn more, Sign up, or Call buttons',
			'Review replies from Inbox'
		],
		limitations: [
			'Google reviews every post, so it stays pending until Google decides.',
			'Google offers no per-post insights, so post analytics are unavailable.'
		],
		verification:
			'Wait for Google to accept the first post, then check it on the Business Profile.',
		docsUrl: 'https://openpo.st/docs/self-hosting/integrations/google-business'
	},
	{
		slug: 'telegram',
		name: 'Telegram',
		short: 'telegram',
		tag: 'Bot connection',
		requiresProviderApproval: false,
		implementationDetail: 'Instance-owned bot connection',
		description:
			'Connect a Telegram channel or group through an instance-owned bot, then schedule text and media messages.',
		heroTitle: 'Send your channel update through a connected Telegram chat',
		preview: {
			label: 'Telegram chat',
			headline: 'A scheduled channel update',
			body: 'Text and media go through the verified chat connection.',
			detail: `${PLATFORM_LIMITS.telegram.charLimit.toLocaleString('en-US')} characters`,
			chips: ['Bot', 'Up to 10 media', 'No backfill']
		},
		accountRequirement:
			'A channel or group where the instance bot is an administrator with permission to post.',
		auth: 'One-time chat command',
		setup: [
			'Add the instance bot as an administrator with permission to post in the channel or group.',
			'Generate the one-time command in OpenPost and post it inside that chat.',
			'Refresh your accounts to confirm the chat, then send a small test message.'
		],
		formats: [
			{
				name: 'Message',
				text: `${PLATFORM_LIMITS.telegram.charLimit.toLocaleString('en-US')} characters`,
				media: 'Text only'
			},
			{
				name: 'Message with media',
				text: `${TELEGRAM_CAPTION_LIMIT.toLocaleString('en-US')}-character caption`,
				media: 'Up to 10 media items in one group'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.telegram.charLimit.toLocaleString()} characters`,
			PLATFORM_LIMITS.telegram.media,
			`Media captions allow up to ${TELEGRAM_CAPTION_LIMIT.toLocaleString('en-US')} characters`,
			'Observation starts at installation; earlier messages are never backfilled'
		],
		limitations: [
			'The bot must remain an administrator with posting permission.',
			'The connection command works once for one chat and expires after 15 minutes.',
			'Post the command inside the destination chat. A command sent anywhere else does nothing.'
		],
		verification: 'Send a test message to the exact chat and confirm it arrives before scheduling.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'discord',
		name: 'Discord',
		short: 'discord',
		tag: 'Messages and files',
		requiresProviderApproval: false,
		implementationDetail: 'Built-in webhook connection',
		description:
			'Connect a Discord channel webhook, then schedule text and up to 10 file attachments.',
		heroTitle: 'Schedule a message and its files for a Discord channel',
		preview: {
			label: 'Discord channel',
			headline: 'A scheduled channel update',
			body: 'Text, files, alt text, and reply links are sent through the channel webhook.',
			detail: `${PLATFORM_LIMITS.discord.charLimit.toLocaleString('en-US')} characters`,
			chips: ['Webhook', 'Up to 10 files', 'Reply links']
		},
		accountRequirement:
			'An incoming webhook URL for a Discord channel where you can manage integrations.',
		auth: 'Incoming webhook URL',
		setup: [
			'Create an incoming webhook in the Discord channel settings.',
			'Copy the webhook URL and connect it from Social accounts in OpenPost.',
			'Publish a small test message and file, then keep the webhook URL private.'
		],
		formats: [
			{
				name: 'Message',
				text: `${PLATFORM_LIMITS.discord.charLimit.toLocaleString('en-US')} characters`,
				media: 'Text only'
			},
			{
				name: 'Message with files',
				text: `${PLATFORM_LIMITS.discord.charLimit.toLocaleString('en-US')} characters`,
				media: 'Up to 10 images or one video in the current post formats'
			}
		],
		limits: [
			`${PLATFORM_LIMITS.discord.charLimit.toLocaleString()} characters`,
			PLATFORM_LIMITS.discord.media,
			'OpenPost uses a safe 10 MiB limit for each file',
			'Scheduled messages do not notify users or roles by default'
		],
		limitations: [
			'A webhook can publish and delete its own messages, but it cannot read the channel inbox.',
			'The webhook URL acts like a password. Anyone who has it can post to the channel.',
			'The Discord server or account may enforce a different upload limit.'
		],
		verification:
			'Test the exact webhook and file type before you rely on it for scheduled messages.',
		docsUrl: 'https://openpo.st/docs/guides/accounts'
	},
	{
		slug: 'devnull',
		name: 'dev/null',
		short: 'devnull',
		tag: 'Commits, replies, images',
		requiresProviderApproval: false,
		implementationDetail: 'Built-in SSH key connection',
		description:
			'Connect your dev/null username and SSH key, then schedule commits, replies, and image posts.',
		heroTitle: 'Schedule a dev/null commit without opening a terminal',
		preview: {
			label: 'dev/null commit',
			headline: 'A scheduled commit',
			body: 'Each commit is signed with the key on your GitHub account before dev/null publishes it.',
			detail: `${PLATFORM_LIMITS.devnull.charLimit.toLocaleString('en-US')} characters`,
			chips: ['SSH key', 'Up to 3 images', 'Replies']
		},
		accountRequirement:
			'A dev/null username and a dedicated SSH private key whose public half is on your GitHub account.',
		auth: 'SSH private key',
		setup: [
			'Add the public half of an SSH key to your GitHub account, then sign in at dev-null.sh so it picks the key up.',
			'Connect your dev/null username and private key from Social accounts in OpenPost.',
			'Publish a test commit and open the resulting link from the post details.'
		],
		formats: [
			{
				name: 'Commit',
				text: `3 to ${PLATFORM_LIMITS.devnull.charLimit.toLocaleString('en-US')} characters`,
				media: 'Text only'
			},
			{
				name: 'Commit with images',
				text: `3 to ${PLATFORM_LIMITS.devnull.charLimit.toLocaleString('en-US')} characters`,
				media: 'Up to 3 JPEG, PNG, or WebP images of 10 MB or less'
			},
			{
				name: 'Reply',
				text: `3 to ${PLATFORM_LIMITS.devnull.charLimit.toLocaleString('en-US')} characters`,
				media: 'Text only'
			}
		],
		limits: [
			'3 to 4000 characters per commit',
			'Up to 3 images, 10 MB each',
			'10 commits a minute',
			'New accounts need approval before commits go public'
		],
		limitations: [
			'OpenPost stores your SSH private key encrypted and uses it only to sign commit payloads.',
			'Polls, quotes, and image descriptions are not supported by the dev/null commit API.',
			'Pending commits are visible only to you until dev/null approves the account.'
		],
		verification:
			'Publish a test commit and confirm the link before you rely on scheduled commits.',
		docsUrl: 'https://openpo.st/docs/self-hosting/integrations/devnull'
	}
] as const;

// SAFETY: publicClaimManifest is generated from the public provider claim schema used by PublicProviderClaim.
const publicProviderClaims = publicClaimManifest.claims as PublicProviderClaim[];

export const platforms = platformImplementations.map((platform) => {
	const certifiedOutputProfiles = publicProviderClaims
		.filter((claim) => claim.subject.provider === platform.slug)
		.map((claim) => claim.subject.output_profile)
		.sort();
	return {
		...platform,
		implementationState: 'implemented' as const,
		certifiedOutputProfiles,
		managedCertificationState:
			certifiedOutputProfiles.length > 0
				? ('exact_claims_current' as const)
				: ('no_current_claim' as const),
		managedCertificationDetail:
			certifiedOutputProfiles.length > 0
				? `${certifiedOutputProfiles.length} exact provider-format certification claim${certifiedOutputProfiles.length === 1 ? ' is' : 's are'} current.`
				: 'No Hosted service provider-format certification claim is current.'
	};
});

/** Channels a visitor can use today. Every channel count on the site comes from here. */
export const availablePlatforms = platforms.filter((platform) => platform.tag !== selfHostedTag);
export const availableChannelCount = availablePlatforms.length;

export const tools = [
	...browserExtensions,
	...previewTools,
	...mediaTools,
	{
		slug: 'social-media-video-editor',
		name: 'Social media video editor',
		description: 'Cut clips and add captions in your browser, with no watermark.'
	},
	{
		slug: 'social-media-image-editor',
		name: 'Social media image editor',
		description: 'Design a post graphic or carousel and export with no watermark.'
	},
	{
		slug: 'multi-platform-character-counter',
		name: 'Social media character counter',
		description: 'See if your draft fits each network’s limit.'
	},
	{
		slug: 'post-preview-generator',
		name: 'Post preview generator',
		description: 'See how your post and media look on each network before you publish.'
	},
	{
		slug: 'thread-splitter',
		name: 'Thread splitter',
		description: 'Break a long draft into posts that fit your network’s limit.'
	},
	{
		slug: 'fediverse-handle-checker',
		name: 'Social handle checker',
		description: 'Check a Bluesky or Mastodon handle before you post it.'
	},
	{
		slug: 'linkedin-text-formatter',
		name: 'LinkedIn text formatter',
		description: 'Clean up spacing and bullets for LinkedIn.'
	},
	{
		slug: 'best-time-to-post-calculator',
		name: 'Timezone posting planner',
		description: 'Map your weekly posting slots to your audience’s timezone.'
	},
	{
		slug: 'utm-link-builder',
		name: 'UTM link builder',
		description: 'Tag a link with UTM parameters and copy it.'
	}
] as const;

export type MarketingToolSlug = (typeof tools)[number]['slug'];

export function getToolCategory(slug: MarketingToolSlug) {
	if (browserExtensions.some((extension) => extension.slug === slug)) return 'Extensions';
	if (slug === 'post-preview-generator' || previewTools.some((tool) => tool.slug === slug))
		return 'Previews';
	if (slug === 'social-media-video-editor') return 'Video';
	if (slug === 'social-media-image-editor') return 'Images';
	return mediaTools.find((tool) => tool.slug === slug)?.category ?? 'Writing & planning';
}

export const faqs = [
	{
		id: 'free-trial',
		category: 'billing',
		question: 'How does the free trial work?',
		answer: `${managedAccessSummary} Checkout shows the renewal price and date first.`,
		learnMore: { label: 'Compare plans', href: '/pricing' }
	},
	{
		id: 'choose-plan',
		category: 'billing',
		question: 'Which plan do I need?',
		answer:
			'Solo is for just you, Team is for a small crew, and Agency is for managing clients. Every plan has the same features; higher plans only add workspaces and people.',
		learnMore: { label: 'Compare plans', href: '/pricing' }
	},
	{
		id: 'free-editors',
		category: 'creating',
		question: 'Can I use the image and video editors without an account?',
		answer:
			'Yes. Both editors are free in your browser with no account and no watermark. Projects stay on your device unless you save them to OpenPost.',
		learnMore: { label: 'Open the free tools', href: '/tools' }
	},
	{
		id: 'cancel',
		category: 'billing',
		question: 'Can I cancel before I’m charged?',
		answer:
			'Yes. You pay nothing today, and checkout shows the date and amount of the first charge. Cancel in billing settings before then and you pay nothing at all.',
		learnMore: { label: 'Read the refund policy', href: '/refunds' }
	},
	{
		id: 'ai-writing',
		category: 'creating',
		question: 'Can OpenPost write posts for me?',
		answer:
			'Yes. AI can brainstorm, draft or rewrite a post for another network, or you can write everything yourself. Check the words and facts before you schedule.',
		learnMore: { label: 'See how it works', href: '/#features' }
	},
	{
		id: 'video-editor',
		category: 'creating',
		question: 'What do the image and video editors do?',
		answer:
			'The image editor handles text, layers, color and multi-page designs. The video editor adds recording, trimming, captions and a timeline. Video editing is in beta and works best in desktop Chrome or Edge.',
		learnMore: { label: 'Try the editors', href: '/tools' }
	},
	{
		id: 'channels',
		category: 'publishing',
		question: 'Which social networks work right now?',
		answer: `OpenPost connects to ${availableChannelCount} networks, depending on your account type. OpenPost Cloud posting hasn’t finished its final live checks yet. Check the network page or contact us before counting on it for a big launch.`,
		learnMore: { label: 'See all networks', href: '/platforms' }
	},
	{
		id: 'assistant-permissions',
		category: 'publishing',
		question: 'Can ChatGPT or Claude post without asking me?',
		answer:
			'Only if you let it. Give it read access and it can look around but change nothing. Give it full access and it can also write, schedule and publish, so ask for drafts if you want to read them first.',
		learnMore: { label: 'Connect an assistant', href: 'https://openpo.st/docs/mcp' }
	},
	{
		id: 'open-source',
		category: 'billing',
		question: 'It’s open source. Why would I pay?',
		answer:
			'So you never have to think about servers, updates, backups or developer accounts at each network. If you like doing that, the same code is free to run yourself, and you can move whenever you want.',
		learnMore: {
			label: 'Read the self-hosting guide',
			href: 'https://openpo.st/docs/self-hosting'
		}
	},
	{
		id: 'failed-post',
		category: 'publishing',
		question: 'What happens if a post fails?',
		answer:
			'You see which network failed and why. Fix it and retry only that one. The posts that already went out are left alone.',
		learnMore: {
			label: 'Help with scheduled posts',
			href: 'https://openpo.st/docs/guides/scheduling'
		}
	},
	{
		id: 'analytics',
		category: 'publishing',
		question: 'Do I get analytics?',
		answer:
			'Yes, when a network shares them. Account growth, post stats, comments and replies depend on what each connected account provides.',
		learnMore: {
			label: 'See how analytics work',
			href: 'https://openpo.st/docs/guides/analytics'
		}
	},
	{
		id: 'extra-charges',
		category: 'billing',
		question: 'Will I pay extra for AI, networks or people?',
		answer:
			'No. The price is the price. Your plan includes its people, workspaces, networks and AI writing, with no credit packs and no overage bills. Each workspace has its own limits, and tax is added at checkout.',
		learnMore: { label: 'See what is included', href: '/pricing' }
	},
	{
		id: 'agency-clients',
		category: 'billing',
		question: 'Can I keep each client separate?',
		answer:
			'Yes. Each client gets their own workspace with separate accounts, posts, media and people. Account, post and storage limits apply per workspace, and the Agency plan includes the most.',
		learnMore: { label: 'OpenPost for agencies', href: '/agencies' }
	},
	{
		id: 'client-approval',
		category: 'publishing',
		question: 'Can clients approve posts before they go live?',
		answer:
			'Yes. Invite them with the Approver role so they can approve or ask for changes. A post you send them can’t be scheduled until its current version is approved. Each reviewer uses one seat in that workspace.',
		learnMore: { label: 'See client approvals', href: '/agencies' }
	},
	{
		id: 'privacy',
		category: 'account',
		question: 'How do you keep my social accounts safe?',
		answer:
			'We encrypt the connection keys for every social account. You can lock your sign-in with a passkey or two-factor authentication, and sign out active sessions anytime in account settings.',
		learnMore: { label: 'Read about security', href: '/security' }
	},
	{
		id: 'support',
		category: 'account',
		question: 'Where do I go if I get stuck?',
		answer:
			'Check the guides for walkthroughs, or email us about your account, billing or a bug. For ideas and general questions, drop into Discord.',
		learnMore: { label: 'Contact us', href: '/contact' }
	}
] as const;
export const faqCategories = [
	{ id: 'creating', label: 'Writing and media', description: 'AI writing, images and video.' },
	{
		id: 'publishing',
		label: 'Publishing',
		description: 'Networks, failures, approvals and stats.'
	},
	{
		id: 'billing',
		label: 'Plans and billing',
		description: 'The trial, plans, canceling and self-hosting.'
	},
	{ id: 'account', label: 'Your account', description: 'Security and support.' }
] as const;

export function getPlatform(slug: string) {
	return platforms.find((platform) => platform.slug === slug);
}

export function getTool(slug: string) {
	return tools.find((tool) => tool.slug === slug);
}

export type MarketingPlatform = (typeof platforms)[number];
