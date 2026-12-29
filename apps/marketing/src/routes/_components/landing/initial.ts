const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Returns the first user-perceived grapheme cluster, safe for emoji and combining marks. */
export function firstGrapheme(value: string): string {
	return graphemeSegmenter.segment(value.trim()).containing(0)?.segment ?? '';
}
