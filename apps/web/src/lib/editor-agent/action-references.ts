const REFERENCE = /^\$(\d+|[A-Za-z_][\w-]*)((?:\.[A-Za-z_]\w*|\[\d+\])*)$/;

export interface ActionReference {
	/** The position of an earlier action, counted from 1, or the ref name it was given. */
	source: string;
	/** Keys to follow in its result. Empty means the thing that action made. */
	path: (string | number)[];
}

/**
 * Reads `$2.itemIds[0]` or `$title.id` as a value from an earlier action of the same list.
 * `$19` and `$TSLA` are words people write on a picture, so a value without a path only
 * counts when an action was given that name.
 */
export function readActionReference(
	value: string,
	names: ReadonlySet<string>
): ActionReference | null {
	const match = REFERENCE.exec(value);
	if (!match) return null;
	const [, source, path] = match;
	if (!path && !names.has(source!)) return null;
	return {
		source: source!,
		path: [...path!.matchAll(/\.([A-Za-z_]\w*)|\[(\d+)\]/g)].map(
			([, key, index]) => key ?? Number(index)
		)
	};
}
