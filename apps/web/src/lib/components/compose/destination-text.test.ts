import { describe, expect, it } from 'vitest';
import { appendDestinationSnippet, planDestinationSnippetInsert } from './destination-text.ts';

describe('destination snippet insertion', () => {
	it('appends cleanly with spacing and preserves empty starts', () => {
		expect(appendDestinationSnippet('', '<@&42>')).toBe('<@&42> ');
		expect(appendDestinationSnippet('Release is live', '<@&42>')).toBe('Release is live <@&42>');
		expect(appendDestinationSnippet('Release is live\n', '@everyone')).toBe(
			'Release is live\n@everyone'
		);
	});

	it('updates shared text directly when only Discord is selected and synced', () => {
		expect(
			planDestinationSnippetInsert({
				selectedAccountCount: 1,
				hasVariantOverride: false,
				sharedText: 'Release is live',
				snippet: '<@&42>'
			})
		).toEqual({
			target: 'shared',
			detachedFromShared: false,
			nextText: 'Release is live <@&42>'
		});
	});

	it('detaches only the Discord variant when multiple destinations are selected so other accounts stay clean', () => {
		expect(
			planDestinationSnippetInsert({
				selectedAccountCount: 2,
				hasVariantOverride: false,
				sharedText: 'Release is live',
				snippet: '<@&42>'
			})
		).toEqual({
			target: 'variant',
			detachedFromShared: true,
			nextText: 'Release is live <@&42>'
		});
	});

	it('appends to an existing variant override without re-reporting detachment', () => {
		expect(
			planDestinationSnippetInsert({
				selectedAccountCount: 2,
				hasVariantOverride: true,
				sharedText: 'Shared copy',
				variantText: 'Discord copy',
				snippet: '@everyone'
			})
		).toEqual({
			target: 'variant',
			detachedFromShared: false,
			nextText: 'Discord copy @everyone'
		});
	});
});
