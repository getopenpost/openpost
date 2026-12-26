import { error } from '@sveltejs/kit';
import { entries as components, loadCode, loadDemo } from '#lib/demos/registry.ts';

export const entries = () => components.map(({ slug }) => ({ slug }));

export const load = async ({ params }: { params: { slug: string } }) => {
	const entry = components.find(({ slug }) => slug === params.slug);
	if (!entry) error(404, 'There is no component with this name.');
	const demos = await Promise.all(
		entry.demos.map(async (demo) => ({
			...demo,
			Demo: await loadDemo(entry.slug, demo.file),
			code: await loadCode(entry.slug, demo.file)
		}))
	);
	return { entry, demos };
};
