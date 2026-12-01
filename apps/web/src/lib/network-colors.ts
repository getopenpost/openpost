import { cssColor, type DitherColor, type DitherColorName } from '@openpost/dither/engine';
import { getPlatformKey } from '#lib/utils.ts';

/**
 * Every Analytics chart, legend and note colours a network the same way, so
 * LinkedIn is the same colour in Visibility, Engagement, Audience and the
 * network profile. Colours come from the theme's chart slots (the dither
 * palette), so organization themes still recolour them. The common networks
 * get distinct slots; the rest use a darker shade of a slot. Grey is kept for
 * "Other networks".
 */
const PRIMARY = new Map<string, DitherColorName>([
	['x', 'ink'],
	['linkedin', 'pink'],
	['bluesky', 'purple'],
	['threads', 'orange'],
	['instagram', 'green'],
	['youtube', 'red']
]);

const SHADED = new Map<string, DitherColorName>([
	['facebook', 'pink'],
	['mastodon', 'purple'],
	['tiktok', 'ink'],
	['pinterest', 'red'],
	['discord', 'orange'],
	['telegram', 'green'],
	['googlebusiness', 'orange'],
	['reddit', 'red'],
	['pixelfed', 'green'],
	['lemmy', 'ink'],
	['peertube', 'purple'],
	['piefed', 'pink']
]);

const FALLBACK_SLOTS: readonly DitherColorName[] = [
	'ink',
	'pink',
	'purple',
	'orange',
	'green',
	'red'
];

/** The grey shared by "Other networks" and "Other accounts". */
export const OTHER_NETWORK_COLOR: DitherColor = 'grey';

function shade(name: DitherColorName): DitherColor {
	return `oklch(from ${cssColor(name)} calc(l - 0.16) c h)`;
}

/** The fixed chart colour for a network. */
export function networkColor(platform: string): DitherColor {
	const key = getPlatformKey(platform);
	const primary = PRIMARY.get(key);
	if (primary) return primary;
	const shaded = SHADED.get(key);
	if (shaded) return shade(shaded);
	let hash = 0;
	for (const character of key) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
	return shade(FALLBACK_SLOTS[hash % FALLBACK_SLOTS.length] ?? 'ink');
}

/** The CSS colour for a legend swatch of `platform`. */
export function networkSwatch(platform: string): string {
	return cssColor(networkColor(platform));
}
