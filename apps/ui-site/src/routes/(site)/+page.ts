import { entries, loadDemo } from '#lib/demos/registry.ts';

export const load = async () => ({
	tiles: await Promise.all(
		entries.map(async (entry) => ({
			entry,
			Demo: await loadDemo(entry.slug, entry.demos[0].file)
		}))
	)
});
