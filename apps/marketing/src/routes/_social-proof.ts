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
	tone?: 'mint' | 'blue' | 'lilac';
	/** Where the quote appears on the landing page. Every quote appears once. */
	placement: 'strip' | 'wall';
	/** A shorter cut of the same words for the strip under the hero. */
	excerpt?: string;
}

const discordSource = {
	platform: 'discord',
	sourceLabel: 'Discord',
	sourceUrl: discordCommunityUrl
} as const;

/** Ordered for reading. The home page wall shows every quote in this order; phones show the first five. */
export const socialProofQuotes: readonly SocialProofQuote[] = [
	{
		quote:
			'I really appreciate your work so far, after testing a few similar apps this is by far the best one in most of aspects.',
		author: 'Risa',
		context: 'in the OpenPost Discord',
		...discordSource,
		checked: '2026-12-08',
		placement: 'strip'
	},
	{
		quote:
			'Running OpenPost on my Synology NAS has streamlined my entire content process. Having the editors, drafts, and analytics all self-hosted on the NAS removed the need to jump between multiple cloud tools and keeps everything private on my own hardware.',
		excerpt: 'Running OpenPost on my Synology NAS has streamlined my entire content process. …',
		author: 'Marius Bogdan Lixandru',
		context: 'Marius Hosting',
		platform: 'blog',
		sourceLabel: 'Blog',
		sourceUrl: 'https://mariushosting.com/how-to-install-openpost-on-your-synology-nas/',
		checked: '2026-12-08',
		placement: 'strip'
	},
	{
		quote:
			"Rodrigo, it's amazing the work you are putting in, it's crazy every few days seeing new features, sections, and everything, you are building such an amazing tool, really in love with openpost, thank you so much for your work!",
		author: 'Alejandro',
		context: 'in the OpenPost Discord',
		...discordSource,
		checked: '2026-12-08',
		tone: 'lilac',
		placement: 'wall'
	},
	{
		quote: "damn, that's an amazing project, man!",
		author: 'Rob Ramos',
		context: '@rob.tempomusic.fan',
		platform: 'bluesky',
		sourceLabel: 'Bluesky',
		sourceUrl: 'https://bsky.app/profile/rob.tempomusic.fan/post/3mv6dlrgy3227',
		checked: '2026-12-08',
		placement: 'wall'
	},
	{
		quote:
			'Superrrr! I think this was the thing I was missing. I was tired of running cron jobs on my hermes agent for handling social media, this is solution to that problem!',
		excerpt: '… I think this was the thing I was missing. …',
		author: 'u/Gloomy-Recover-9702',
		context: 'r/foss',
		platform: 'reddit',
		sourceLabel: 'Reddit',
		sourceUrl: 'https://www.reddit.com/r/foss/comments/1wa2075/comment/p9k4kj5/',
		checked: '2026-12-08',
		placement: 'strip'
	},
	{
		quote: 'It looks fantastic, great job',
		author: 'u/GreenSundance',
		context: 'r/foss',
		platform: 'reddit',
		sourceLabel: 'Reddit',
		sourceUrl: 'https://www.reddit.com/r/foss/comments/1wa2075/comment/p8g2kn4/',
		checked: '2026-12-08',
		placement: 'wall'
	},
	{
		quote:
			"Good to see your projects! Thanks for OpenPost - I am setting it up rn … Keep publishing, you're doing a great job.",
		author: 'u/sam_sng',
		context: 'r/DigitalEscapeTools',
		platform: 'reddit',
		sourceLabel: 'Reddit',
		sourceUrl: 'https://www.reddit.com/r/DigitalEscapeTools/comments/1wdcb95/comment/pexh440/',
		checked: '2026-12-08',
		tone: 'blue',
		placement: 'wall'
	},
	{
		quote:
			"Great work @Rodrigo ! I'm still getting the self-hosted install setup, but so far so good.",
		author: 'gazuga',
		context: 'in the OpenPost Discord',
		...discordSource,
		checked: '2026-12-08',
		tone: 'mint',
		placement: 'wall'
	},
	{
		quote: 'Really cool concept for content creators👍',
		author: 'u/Kiruto091',
		context: 'r/selfhosted',
		platform: 'reddit',
		sourceLabel: 'Reddit',
		sourceUrl: 'https://www.reddit.com/r/selfhosted/comments/1w39zzb/comment/p71y5s6/',
		checked: '2026-12-08',
		placement: 'wall'
	}
];

/** The short quotes under the hero. They show `excerpt` when set, else the whole quote. */
export const socialProofStrip = socialProofQuotes.filter((item) => item.placement === 'strip');

/** The quotes in the wall, none of which repeat the strip. */
export const socialProofWall = socialProofQuotes.filter((item) => item.placement === 'wall');
