function normalize(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase();
}

export function accountSearch(query: string) {
	const terms = normalize(query).trim().split(/\s+/);
	return (text: string) => {
		const searchable = normalize(text);
		return terms.every((term) => searchable.includes(term));
	};
}

export function matchesAccountSearch(text: string, query: string): boolean {
	return !query.trim() || accountSearch(query)(text);
}
