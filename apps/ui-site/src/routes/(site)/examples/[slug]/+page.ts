import { error } from '@sveltejs/kit';
import { examples } from '#lib/site/examples.ts';

export const entries = () => examples.map(({ slug }) => ({ slug }));

export const load = ({ params }: { params: { slug: string } }) => {
	const example = examples.find(({ slug }) => slug === params.slug);
	if (!example) error(404, 'There is no example with this name.');
	return { example };
};
