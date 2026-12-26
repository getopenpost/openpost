import { groups, loadDemo } from '#lib/demos/registry.ts';

export const load = async () => ({
	tiles: await Promise.all(
		groups
			.flatMap(({ entries }) => entries)
			.map(async (entry) => ({
				entry,
				wide: entry.demos[0].wide,
				Demo: await loadDemo(entry.slug, entry.demos[0].file)
			}))
	)
});
