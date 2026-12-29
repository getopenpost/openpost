const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const words = (name: string) => name.match(/[^\s._-]+/g) ?? [];

/** Whole graphemes, so an emoji or an accented letter is never cut in half. */
const leading = (word: string, count: number) =>
	Array.from(graphemes.segment(word), ({ segment }) => segment)
		.slice(0, count)
		.join('');

function initialsOf(parts: string[]) {
	return parts
		.filter((_, index) => index === 0 || index === parts.length - 1)
		.map((part) => leading(part, 1))
		.join('')
		.toUpperCase();
}

export function workspaceInitials(name: string) {
	return initialsOf(words(name)) || 'O';
}

/**
 * A person's first and last initials, or the first two letters of a single name. Takes a name, a
 * handle or an email address. Pass 1 where only one letter fits.
 */
export function personInitials(name: string, count: 1 | 2 = 2) {
	const parts = words(
		name
			.trim()
			.replace(/^@+/, '')
			.replace(/^(\S+?)@\S+$/, '$1')
	);
	if (!parts[0]) return '?';
	if (count === 1 || parts.length === 1) return leading(parts[0], count).toUpperCase();
	return initialsOf(parts);
}
