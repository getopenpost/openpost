const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function workspaceInitials(name: string) {
	const parts = name.match(/[^\s._-]+/g);
	if (!parts) return 'O';
	return parts
		.filter((_, index) => index === 0 || index === parts.length - 1)
		.map((part) => graphemes.segment(part).containing(0)?.segment)
		.join('')
		.toUpperCase();
}
