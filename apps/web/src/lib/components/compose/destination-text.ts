export interface DestinationSnippetPlan {
	target: 'shared' | 'variant';
	detachedFromShared: boolean;
	nextText: string;
}

export function appendDestinationSnippet(current: string, snippet: string): string {
	const trimmedSnippet = snippet.trim();
	if (!trimmedSnippet) return current;
	if (!current) return `${trimmedSnippet} `;
	return /\s$/.test(current) ? `${current}${trimmedSnippet}` : `${current} ${trimmedSnippet}`;
}

export function planDestinationSnippetInsert(input: {
	selectedAccountCount: number;
	hasVariantOverride: boolean;
	sharedText: string;
	variantText?: string;
	snippet: string;
}): DestinationSnippetPlan {
	const shouldUseVariant = input.hasVariantOverride || input.selectedAccountCount > 1;
	const baseText = shouldUseVariant ? (input.variantText ?? input.sharedText) : input.sharedText;
	return {
		target: shouldUseVariant ? 'variant' : 'shared',
		detachedFromShared: shouldUseVariant && !input.hasVariantOverride,
		nextText: appendDestinationSnippet(baseText, input.snippet)
	};
}
