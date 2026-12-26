import type { components } from '@openpost/api-contract';

export type Schemas = components['schemas'];
export type Publication = Schemas['PublicationResponse'];

export const workspaceID = '5a3c1c52-0f7e-4c53-9f0e-6a1d2f3b4c5d';
export const organizationID = '8d1f6f2e-3b6a-4b39-8f0c-1c2d3e4f5a6b';
export const martaID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
export const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const MINUTE = 60_000;
const DAY = 86_400_000;

/** Every date on the sample pages counts from here, so they never age. */
export const now = new Date();

export const iso = (time: number | Date) => new Date(time).toISOString();
export const minutesAgo = (minutes: number) => iso(now.getTime() - minutes * MINUTE);

/** A clock time on the day `days` from today, in the viewer's own time zone. */
export function at(days: number, clock: string): string {
	const [hour, minute] = clock.split(':').map(Number);
	const date = new Date(now);
	date.setDate(date.getDate() + days);
	date.setHours(hour, minute, 0, 0);
	return date.toISOString();
}

/** The calendar day of a moment, as `2026-08-20`. */
export function dayKey(moment: string | number | Date): string {
	const date = new Date(moment);
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Whole calendar days from `day` until today. */
export const daysSince = (day: string) =>
	Math.round((Date.parse(dayKey(now)) - Date.parse(day)) / DAY);

/** Part of today that is already over, so "earlier today" is right at any hour. */
function earlierToday(share: number): string {
	const midnight = new Date(now).setHours(0, 0, 0, 0);
	const step = 5 * MINUTE;
	return iso(Math.floor((midnight + (now.getTime() - midnight) * share) / step) * step);
}
const soon = iso(Math.ceil((now.getTime() + 35 * MINUTE) / (5 * MINUTE)) * 5 * MINUTE);

/** The same number for the same words, between 0 and 1. */
export function chance(seed: string): number {
	let hash = 2166136261;
	for (const letter of seed) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
	hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
	return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296;
}

export type Platform = 'instagram' | 'threads' | 'pinterest' | 'facebook' | 'bluesky' | 'mastodon';

export interface SampleAccount {
	id: string;
	platform: Platform;
	username: string;
	address: string;
	instance: string;
	followers: number;
	/** Followers gained in an ordinary week. */
	weekly: number;
	/** Views one ordinary post gets, or null where the network does not report them. */
	views: number | null;
	/** Reactions one ordinary post gets. */
	reactions: number;
}

const account = (
	platform: Platform,
	username: string,
	address: string,
	numbers: Pick<SampleAccount, 'followers' | 'weekly' | 'views' | 'reactions'>,
	instance = ''
): SampleAccount => ({
	id: `sample-${platform}`,
	platform,
	username,
	address,
	instance,
	...numbers
});

export const accounts: SampleAccount[] = [
	account('instagram', 'littletramstudio', 'https://www.instagram.com/littletramstudio', {
		followers: 8412,
		weekly: 46,
		views: 2350,
		reactions: 176
	}),
	account('threads', 'littletramstudio', 'https://www.threads.net/@littletramstudio', {
		followers: 2968,
		weekly: 31,
		views: 1180,
		reactions: 58
	}),
	account('pinterest', 'littletramstudio', 'https://www.pinterest.com/littletramstudio', {
		followers: 1874,
		weekly: 12,
		views: 1640,
		reactions: 41
	}),
	account('facebook', 'Little Tram Studio', 'https://www.facebook.com/littletramstudio', {
		followers: 1236,
		weekly: 3,
		views: 410,
		reactions: 19
	}),
	account('bluesky', 'littletram.example', 'https://bsky.app/profile/littletram.example', {
		followers: 962,
		weekly: 17,
		views: null,
		reactions: 34
	}),
	account(
		'mastodon',
		'littletram',
		'https://craft.example/@littletram',
		{ followers: 418, weekly: 5, views: null, reactions: 14 },
		'https://craft.example'
	)
];
export const accountOf = (platform: Platform) =>
	accounts.find((item) => item.platform === platform)!;
export const accountByID = (id: string) => accounts.find((item) => item.id === id);

export const logo = '/samples/logo.svg';
export const settingsName = 'Little Tram Studio';

export interface Picture {
	id: string;
	url: string;
	file: string;
	alt: string;
	width: number;
	height: number;
	size: number;
	days: number;
	tags: string[];
}

/**
 * The app builds some picture addresses itself, as `/media/{id}/thumb/sm`. With this id the
 * browser reads them as `/samples/{name}.webp`, so every size is the one file.
 */
const picture = (
	name: string,
	file: string,
	alt: string,
	[width, height, size]: [number, number, number],
	days: number,
	tags: string[]
): Picture => ({
	id: `../samples/${name}.webp?`,
	url: `/samples/${name}.webp`,
	file,
	alt,
	width,
	height,
	size,
	days,
	tags
});

export const pictures = {
	cup: picture(
		'cup',
		'green-cup-morning.webp',
		'A green glazed cup of coffee on its saucer, on the studio table',
		[1200, 800, 73714],
		4,
		['Moss glaze', 'Cups']
	),
	hands: picture(
		'hands',
		'shelf-check.webp',
		'Two hands setting a green cup on a wooden shelf beside three others',
		[1200, 800, 50776],
		9,
		['Moss glaze', 'Behind the scenes']
	),
	portrait: picture(
		'shelf-light',
		'shelf-check-portrait.webp',
		'Hands lining up green cups on a shelf in window light',
		[880, 1100, 44778],
		9,
		['Moss glaze', 'Behind the scenes']
	),
	shelf: picture(
		'shelf',
		'four-cups.webp',
		'Four green cups in a row on a wooden shelf',
		[720, 480, 27800],
		12,
		['Moss glaze', 'Shop']
	),
	clay: picture(
		'clay',
		'unglazed-and-glazed.webp',
		'A rough unglazed beaker next to a finished green cup',
		[640, 800, 42580],
		18,
		['Behind the scenes']
	),
	evening: picture(
		'print-evening',
		'estuary-evening-print.webp',
		'Print of an estuary at dusk with an orange horizon',
		[1000, 800, 23572],
		24,
		['Estuary prints', 'Shop']
	),
	morning: picture(
		'print-morning',
		'estuary-morning-print.webp',
		'Print of an estuary in pale morning light',
		[1000, 800, 18782],
		24,
		['Estuary prints', 'Shop']
	),
	linocut: picture(
		'linocut',
		'headland-linocut.webp',
		'White on black linocut of a rocky headland',
		[1200, 675, 88662],
		33,
		['Linocuts']
	),
	tram: picture(
		'tram',
		'night-tram.webp',
		'An orange tram on a wet street at night',
		[1000, 800, 45008],
		41,
		['Lisbon']
	)
};
export const allPictures = Object.values(pictures);
export const pictureByID = (id: string) => allPictures.find((item) => item.id === id);

export const mediaSummary = (item: Picture, order = 0): Schemas['MediaSummary'] => ({
	id: item.id,
	url: item.url,
	alt_text: item.alt,
	analysis_status: 'ready',
	aspect_ratio: `${item.width}:${item.height}`,
	display_order: order,
	dominant_type: 'image',
	duration_ms: 0,
	frame_rate: 0,
	width: item.width,
	height: item.height,
	mime_type: 'image/webp',
	original_filename: item.file,
	public_url_ready: true,
	public_url_status: 200,
	size: item.size
});

export interface PostSpec {
	id: string;
	title: string;
	body: string;
	/** Later posts of a thread. */
	more?: string[];
	pictures?: Picture[];
	on: Platform[];
	when: string;
	status: 'published' | 'scheduled' | 'draft' | 'failed';
	/** How well it did beside an ordinary post. */
	reach?: number;
	/** Text one network gets instead of the shared one. */
	own?: Partial<Record<Platform, string>>;
	firstComment?: Partial<Record<Platform, string>>;
	/** The network that refused it. */
	refusedBy?: Platform;
	review?: 'pending' | 'approved';
}

export const postID = (name: string) => `sample-post-${name}`;
export const draftInProgressID = postID('moss-restock');

const { cup, hands, portrait, shelf, clay, evening, morning, linocut, tram } = pictures;
const published = 'published' as const;
const scheduled = 'scheduled' as const;

export const postSpecs: PostSpec[] = [
	// Out already
	{
		id: 'kiln-open',
		title: 'Kiln opened before breakfast',
		body: 'Opened the kiln before breakfast. Thirty one cups went in, thirty came out. The one we lost cracked along the handle, so it holds pencils now.',
		pictures: [hands],
		on: ['instagram', 'threads', 'bluesky', 'facebook'],
		when: earlierToday(0.42),
		status: published,
		reach: 1.25
	},
	{
		id: 'open-today',
		title: 'Studio door is open today',
		body: 'The studio door is open until six today. Come and see the new prints, or just warm up next to the kiln.',
		on: ['threads', 'mastodon'],
		when: earlierToday(0.68),
		status: published,
		reach: 0.7
	},
	{
		id: 'handle-question',
		title: 'Two fingers or three?',
		body: 'Serious question for cup people: two fingers through the handle or three? We are shaping the spring batch this week and Marta and I do not agree.',
		pictures: [cup],
		on: ['instagram', 'threads', 'bluesky', 'mastodon'],
		when: at(-1, '18:30'),
		status: published,
		reach: 2.6
	},
	{
		id: 'evening-print',
		title: 'Estuary, evening',
		body: 'Estuary, evening. Five layers, one of them printed twice because the first orange looked like a traffic cone. Edition of 60.',
		pictures: [evening],
		on: ['instagram', 'pinterest', 'facebook'],
		when: at(-2, '12:15'),
		status: published,
		reach: 1.4
	},
	{
		id: 'parcel-week',
		title: 'How we pack a cup',
		body: 'We posted 44 parcels last week and none broke. Two layers of paper, a snug box, and no air to move around in. That is the whole trick.',
		on: ['threads', 'bluesky'],
		when: at(-3, '09:10'),
		status: published,
		reach: 0.9
	},
	{
		id: 'saturday-class',
		title: 'Saturday class photos',
		body: 'Eight people, eight first bowls, one very patient wheel. Next Saturday class has two seats left.',
		pictures: [clay],
		on: ['instagram', 'facebook', 'pinterest'],
		when: at(-4, '17:45'),
		status: 'failed',
		reach: 0.9,
		refusedBy: 'pinterest'
	},
	{
		id: 'before-after',
		title: 'Before glaze, after glaze',
		body: 'Left: bisque fired, rough, a bit dull. Right: the same clay with our moss glaze after 1,230 degrees. Nothing else changed.',
		pictures: [clay],
		on: ['instagram', 'threads', 'pinterest', 'bluesky'],
		when: at(-6, '18:20'),
		status: published,
		reach: 2.1
	},
	{
		id: 'morning-print',
		title: 'Estuary, morning',
		body: 'The morning one took longer than the evening one. Pale colours show every speck of dust on the screen.',
		pictures: [morning],
		on: ['instagram', 'pinterest', 'mastodon'],
		when: at(-8, '12:00'),
		status: published,
		reach: 1.1
	},
	{
		id: 'price-note',
		title: 'Why a cup costs 28 euros',
		body: 'A cup takes about 50 minutes of hands-on work spread over three weeks. Clay and glaze are 3 euros, the kiln 2, the box 1.50. The rest is time. That is how we got to 28.',
		on: ['threads', 'bluesky', 'mastodon', 'facebook'],
		when: at(-9, '09:30'),
		status: published,
		reach: 2.9
	},
	{
		id: 'four-cups',
		title: 'Four of a kind, almost',
		body: 'Same clay, same glaze, same shelf of the kiln. Look closely and they are four different cups.',
		pictures: [shelf],
		on: ['instagram', 'threads', 'pinterest'],
		when: at(-11, '18:30'),
		status: published,
		reach: 1.3
	},
	{
		id: 'linocut-carving',
		title: 'Six evenings of carving',
		body: 'Six evenings of carving for this headland. You only remove the light, so one slip is a new star in the sky. There are two new stars.',
		pictures: [linocut],
		on: ['instagram', 'mastodon', 'bluesky', 'pinterest'],
		when: at(-14, '19:00'),
		status: published,
		reach: 1.8
	},
	{
		id: 'market-sunday',
		title: 'Market this Sunday',
		body: 'We will be at the riverside market on Sunday from ten to four. Seconds table at half price, cash or card.',
		on: ['facebook', 'threads'],
		when: at(-16, '11:00'),
		status: published,
		reach: 0.8
	},
	{
		id: 'tram-story',
		title: 'About the name',
		body: 'People ask about the name. Our first studio shook every time the tram went past, so every shelf had a lip. We moved, the lips stayed, and so did the name.',
		pictures: [tram],
		on: ['instagram', 'threads', 'facebook', 'mastodon'],
		when: at(-18, '18:15'),
		status: published,
		reach: 2.2
	},
	{
		id: 'glaze-test',
		title: 'Glaze test 41',
		body: 'Glaze test 41. A little more copper, a slower cool. This is the green we were after.',
		pictures: [cup],
		on: ['instagram', 'bluesky', 'pinterest'],
		when: at(-21, '12:40'),
		status: published,
		reach: 1.2
	},
	{
		id: 'wholesale',
		title: 'Cafes, we have a list',
		body: 'We make cups for four cafes now. If you run one and want to try a dozen, write to us. We answer on Mondays.',
		on: ['threads', 'facebook'],
		when: at(-23, '09:00'),
		status: published,
		reach: 0.7
	},
	{
		id: 'shelf-check',
		title: 'Shelf check',
		body: 'Last look before they go to the shop. We turn every handle to the right, then argue about it.',
		pictures: [portrait],
		on: ['instagram', 'threads', 'pinterest', 'facebook'],
		when: at(-26, '18:30'),
		status: published,
		reach: 1.5
	},
	{
		id: 'paper',
		title: 'Paper matters',
		body: 'We changed paper for the prints. 300 g cotton, made two hours north of here. It takes the ink more slowly and the dark tones finally look dark.',
		on: ['threads', 'mastodon', 'bluesky'],
		when: at(-29, '10:20'),
		status: published,
		reach: 1
	},
	{
		id: 'first-firing',
		title: 'First firing of the season',
		body: 'First full firing of the season. The studio smells of hot brick and nobody minds.',
		pictures: [shelf],
		on: ['instagram', 'facebook', 'bluesky'],
		when: at(-33, '17:50'),
		status: published,
		reach: 0.9
	},
	{
		id: 'night-tram',
		title: 'Late walk home',
		body: 'Took the long way home after printing. This orange is going into the next edition.',
		pictures: [tram],
		on: ['instagram', 'threads', 'pinterest'],
		when: at(-37, '20:10'),
		status: published,
		reach: 1.6
	},
	{
		id: 'two-of-us',
		title: 'There are two of us',
		body: 'There are two of us here. One throws, one prints, both sweep. Thank you for making that enough.',
		pictures: [hands],
		on: ['instagram', 'threads', 'facebook', 'mastodon', 'bluesky'],
		when: at(-42, '18:00'),
		status: published,
		reach: 1.9
	},
	{
		id: 'clay-delivery',
		title: '600 kilos of clay',
		body: '600 kilos of clay arrived and the lift is broken. If you were planning to visit, today is a lovely day.',
		on: ['threads', 'bluesky', 'mastodon'],
		when: at(-47, '09:40'),
		status: published,
		reach: 1.7
	},
	{
		id: 'headland-sold',
		title: 'Headland, second edition',
		body: 'The headland linocut sold out in nine days. The second edition is drying now, on a warmer black.',
		pictures: [linocut],
		on: ['instagram', 'pinterest', 'facebook'],
		when: at(-52, '12:30'),
		status: published,
		reach: 1.2
	},
	{
		id: 'saucers',
		title: 'You asked for saucers',
		body: 'You asked for saucers. It took eleven tries to stop them from wobbling. They are in the shop now.',
		pictures: [cup],
		on: ['instagram', 'threads', 'pinterest', 'facebook'],
		when: at(-58, '18:30'),
		status: published,
		reach: 1.4
	},
	{
		id: 'wheel',
		title: 'The wheel is back',
		body: 'The old wheel is back from repair. Same squeak, new belt.',
		on: ['threads', 'mastodon'],
		when: at(-64, '10:00'),
		status: published,
		reach: 0.6
	},
	{
		id: 'estuary-sketch',
		title: 'Where the estuary prints began',
		body: 'The estuary prints began as one sketch on the back of a train ticket. Here is the first colour version.',
		pictures: [morning],
		on: ['instagram', 'pinterest', 'bluesky'],
		when: at(-71, '12:20'),
		status: published,
		reach: 1.1
	},
	{
		id: 'autumn-hours',
		title: 'New studio hours',
		body: 'New studio hours: Tuesday to Saturday, eleven to six. Mondays are for the kiln and for email.',
		on: ['facebook', 'threads', 'mastodon'],
		when: at(-78, '09:15'),
		status: published,
		reach: 0.7
	},
	{
		id: 'copper',
		title: 'Copper is moody',
		body: 'Copper turns green with air and red without it. Every firing is a small negotiation.',
		pictures: [cup],
		on: ['instagram', 'threads', 'bluesky'],
		when: at(-85, '18:30'),
		status: published,
		reach: 1.3
	},

	// Planned
	{
		id: 'last-orders',
		title: 'Last orders for tomorrow’s van',
		body: 'Order before noon tomorrow and your parcel leaves the same day. The van does not wait, we have tried.',
		pictures: [shelf],
		on: ['instagram', 'threads', 'facebook'],
		when: soon,
		status: scheduled
	},
	{
		id: 'mould-tip',
		title: 'A tip for clean handles',
		body: 'Wet the handle, not the cup. It took us two years and a lot of cracked mugs to learn that one.',
		on: ['threads', 'bluesky', 'mastodon'],
		when: at(1, '09:30'),
		status: scheduled
	},
	{
		id: 'print-pair',
		title: 'Morning and evening, as a pair',
		body: 'Morning and evening are now available as a pair. Same estuary, same spot on the wall, twelve hours apart.',
		pictures: [morning, evening],
		on: ['instagram', 'pinterest', 'facebook'],
		when: at(1, '18:30'),
		status: scheduled
	},
	{
		id: 'class-seats',
		title: 'Two seats left on Saturday',
		body: 'Two seats left in the Saturday class. You will make a bowl. It will not be round. You will love it anyway.',
		pictures: [clay],
		on: ['instagram', 'facebook'],
		when: at(2, '12:15'),
		status: scheduled,
		review: 'approved'
	},
	{
		id: 'handle-result',
		title: 'The handle vote',
		body: 'You voted and three fingers won, 212 to 148. Marta would like it noted that she was right.',
		pictures: [cup],
		on: ['instagram', 'threads', 'bluesky', 'mastodon'],
		when: at(3, '18:30'),
		status: scheduled
	},
	{
		id: 'carving-tools',
		title: 'Three tools for a linocut',
		body: 'You need three tools to start a linocut: a small V, a wide U, and a plaster.',
		pictures: [linocut],
		on: ['pinterest', 'mastodon', 'bluesky'],
		when: at(4, '10:00'),
		status: scheduled
	},
	{
		id: 'cafe-visit',
		title: 'Our cups at work',
		body: 'We visited one of the cafes that uses our cups. A year of coffee and not one chipped rim.',
		pictures: [portrait],
		on: ['instagram', 'threads', 'facebook'],
		when: at(5, '17:45'),
		status: scheduled,
		review: 'pending'
	},
	{
		id: 'kiln-night',
		title: 'What happens during a firing',
		body: 'A firing takes fourteen hours. Here is what happens in each of them.',
		more: [
			'Hours one to four: slow. Any water left in the clay has to leave politely.',
			'Hours five to ten: the climb to 1,230 degrees. The glaze melts and the green begins.',
			'Hours eleven to fourteen: we go home, sleep badly, and try not to open the door early.'
		],
		on: ['threads', 'mastodon', 'bluesky'],
		when: at(7, '09:30'),
		status: scheduled
	},
	{
		id: 'tram-edition',
		title: 'Night tram, edition of 80',
		body: 'Night tram is printed, signed and numbered. Edition of 80, in the shop from noon.',
		pictures: [tram],
		on: ['instagram', 'pinterest', 'threads', 'facebook'],
		when: at(10, '12:00'),
		status: scheduled
	},

	// In progress
	{
		id: 'moss-restock',
		title: 'The moss cups are back',
		body: 'The moss cups are back.\n\nThirty of them this time, each a slightly different green, because copper does what it likes at 1,230 degrees. 28 euros with the saucer, and they hold a proper amount of coffee.\n\nIn the shop from Thursday at noon. The last batch was gone by Friday.',
		pictures: [cup],
		on: ['instagram', 'threads', 'bluesky', 'pinterest'],
		when: minutesAgo(6),
		status: 'draft',
		own: {
			bluesky:
				'The moss cups are back.\n\nThirty of them, each a slightly different green, because copper does what it likes at 1,230 degrees. In the shop from Thursday at noon.'
		},
		firstComment: { instagram: 'The link to the shop is in our profile. We post within the EU.' }
	},
	{
		id: 'apprentice',
		title: 'Looking for a Saturday helper',
		body: 'We are looking for someone to help on Saturdays: greet people, wrap cups, make tea. No clay experience needed, steady hands welcome.',
		on: ['instagram', 'facebook'],
		when: minutesAgo(60 * 26),
		status: 'draft'
	},
	{
		id: 'gift-guide',
		title: 'Presents under 40 euros',
		body: 'Three presents under 40 euros that we made ourselves: one cup, one small print, one seat in a class.',
		pictures: [shelf, morning],
		on: ['pinterest', 'instagram'],
		when: minutesAgo(60 * 51),
		status: 'draft'
	},
	{
		id: 'glaze-recipe',
		title: 'Should we share the recipe?',
		body: 'Should we share the moss glaze recipe? We keep going back and forth.',
		on: [],
		when: minutesAgo(60 * 98),
		status: 'draft'
	}
];
