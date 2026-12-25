/* Pictures that placed copies of a block put into its image fields. */
import type { ProjectTimeline } from '../project/types';

type Sequences = Pick<ProjectTimeline, 'items' | 'compositions'>;

export function imageFieldMediaIds({ items, compositions = [] }: Sequences): string[] {
	const fields = new Set(
		compositions.flatMap(({ compositionControls }) =>
			(compositionControls?.controls ?? []).flatMap(({ id, kind }) =>
				kind === 'image' ? [id] : []
			)
		)
	);
	if (fields.size === 0) return [];
	return [items, ...compositions.map((composition) => composition.items)].flatMap((list) =>
		list.flatMap(({ compositionControlOverrides = {} }) =>
			Object.entries(compositionControlOverrides).flatMap(([id, value]) =>
				fields.has(id) ? [value] : []
			)
		)
	);
}
