import { discordCommunityUrl } from './_marketing';

export type SocialProofPlatform = 'discord' | 'reddit' | 'bluesky' | 'blog';

export interface SocialProofQuote {
	/** Verbatim text. An ellipsis marks a cut; words are never changed. */
	quote: string;
	author: string;
	context: string;
	platform: SocialProofPlatform;
	sourceLabel: string;
	sourceUrl: string;
	/** ISO date the quote was last read at its source. */
	checked: string;
	/** The author's profile picture on the source platform. */
	avatar?: string;
}

const discordSource = {
	platform: 'discord',
	sourceLabel: 'Discord',
	sourceUrl: discordCommunityUrl
} as const;

/** Ordered for reading. The home page shows every quote, long ones in one lane and short ones in the other. */
export const socialProofQuotes: readonly SocialProofQuote[] = [
	{
		quote:
			'I really appreciate your work so far, after testing a few similar apps this is by far the best one in most of aspects.',
		author: 'Risa',
		context: 'in the OpenPost Discord',
		...discordSource,
		avatar: '/assets/marketing/people/risa.webp',
		checked: '2026-12-08'
	},
	{
		quote:
			'Running OpenPost on my Synology NAS has streamlined my entire content process. Having the editors, drafts, and analytics all self-hosted on the NAS removed the need to jump between multiple cloud tools and keeps everything private on my own hardware.',
		author: 'Marius Bogdan Lixandru',
		context: 'Marius Hosting',
		platform: 'blog',
		sourceLabel: 'Blog',
		sourceUrl: 'https://mariushosting.com/how-to-install-openpost-on-your-synology-nas/',
		avatar: '/assets/marketing/people/marius.webp',
		checked: '2026-12-08'
	},
	{
		quote: "damn, that's an amazing project, man!",
		author: 'Rob Ramos',
		context: '@rob.tempomusic.fan',
		platform: 'bluesky',
		sourceLabel: 'Bluesky',
		sourceUrl: 'https://bsky.app/profile/rob.tempomusic.fan/post/3mv6dlrgy3227',
		avatar: '/assets/marketing/people/rob-ramos.webp',
		checked: '2026-12-08'
	},
	{
		quote:
			"Rodrigo, it's amazing the work you are putting in, it's crazy every few days seeing new features, sections, and everything, you are building such an amazing tool, really in love with openpost, thank you so much for your work!",
		author: 'Alejandro',
		context: 'in the OpenPost Discord',
		...discordSource,
		avatar: '/assets/marketing/people/alejandro.webp',
		checked: '2026-12-08'
	},
	{
		quote:
			'Superrrr! I think this was the thing I was missing. I was tired of running cron jobs on my hermes agent for handling social media, this is solution to that problem!',
		author: 'u/Gloomy-Recover-9702',
		context: 'r/foss',
		platform: 'reddit',
		sourceLabel: 'Reddit',
		sourceUrl: 'https://www.reddit.com/r/foss/comments/1wa2075/comment/p9k4kj5/',
		checked: '2026-12-08'
	},
	{
		quote: 'It looks fantastic, great job',
		author: 'u/GreenSundance',
		context: 'r/foss',
		platform: 'reddit',
		sourceLabel: 'Reddit',
		sourceUrl: 'https://www.reddit.com/r/foss/comments/1wa2075/comment/p8g2kn4/',
		checked: '2026-12-08'
	},
	{
		quote:
			"Good to see your projects! Thanks for OpenPost - I am setting it up rn … Keep publishing, you're doing a great job.",
		author: 'u/sam_sng',
		context: 'r/DigitalEscapeTools',
		platform: 'reddit',
		sourceLabel: 'Reddit',
		sourceUrl: 'https://www.reddit.com/r/DigitalEscapeTools/comments/1wdcb95/comment/pexh440/',
		checked: '2026-12-08'
	},
	{
		quote:
			"Great work @Rodrigo ! I'm still getting the self-hosted install setup, but so far so good.",
		author: 'gazuga',
		context: 'in the OpenPost Discord',
		...discordSource,
		avatar: '/assets/marketing/people/gazuga.webp',
		checked: '2026-12-08'
	},
	{
		quote: 'Hello, I liked the project 👍 good luck',
		author: 'Houssam',
		context: 'in the OpenPost Discord',
		...discordSource,
		avatar: '/assets/marketing/people/houssam.webp',
		checked: '2026-12-08'
	},

	{
		quote: 'Really cool concept for content creators👍',
		author: 'u/Kiruto091',
		context: 'r/selfhosted',
		platform: 'reddit',
		sourceLabel: 'Reddit',
		sourceUrl: 'https://www.reddit.com/r/selfhosted/comments/1w39zzb/comment/p71y5s6/',
		checked: '2026-12-08'
	}
];
