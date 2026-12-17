import { describe, expect, it } from 'vitest';
import {
	firstSentence,
	isHighlight,
	isOperatorGroup,
	isOperatorItem,
	parseInline,
	plainText,
	presentRelease,
	readsPlain
} from '@openpost/changelog/release-items';

describe('parseInline', () => {
	it('reads bold, code and links', () => {
		expect(parseInline('A **Create draft** step sets `url`, see [docs](https://x.dev/a).')).toEqual(
			[
				{ type: 'text', text: 'A ' },
				{ type: 'strong', text: 'Create draft' },
				{ type: 'text', text: ' step sets ' },
				{ type: 'code', text: 'url' },
				{ type: 'text', text: ', see ' },
				{ type: 'link', text: 'docs', href: 'https://x.dev/a' },
				{ type: 'text', text: '.' }
			]
		);
	});

	it('keeps HTML as literal text', () => {
		expect(parseInline('<script>alert(1)</script> <b>x</b>')).toEqual([
			{ type: 'text', text: '<script>alert(1)</script> <b>x</b>' }
		]);
	});

	it('drops links that are not http(s)', () => {
		const tokens = parseInline(
			'[a](javascript:alert(1)) [b](javascript:void0) [c](mailto:a@b.c) [d](data:text/html,1) [e](//x.dev)'
		);
		expect(tokens.some((token) => token.type === 'link')).toBe(false);
		expect(plainText(tokens)).toBe('[a](javascript:alert(1)) b c d e');
	});

	it('keeps unbalanced markers as typed', () => {
		expect(plainText(parseInline('a **b and `c and [d](https://e'))).toBe(
			'a **b and `c and [d](https://e'
		);
	});

	it('does not read markers inside code', () => {
		expect(parseInline('`**not bold**`')).toEqual([{ type: 'code', text: '**not bold**' }]);
	});
});

describe('firstSentence', () => {
	it('keeps short notes whole', () => {
		expect(plainText(firstSentence(parseInline('One. Two.')))).toBe('One. Two.');
	});

	it('cuts a long note after its first sentence, not inside code', () => {
		const long = `Hides \`https://\`. Then ${'more words '.repeat(20)}.`;
		expect(plainText(firstSentence(parseInline(long)))).toBe('Hides https://.');
	});
});

describe('operator rule', () => {
	it.each([
		'Set `OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD=true` to stop requesting uploads.',
		'`openpost post update --content` now derives the title.',
		'The `mcp:read` and `mcp:full` scopes can now be registered.',
		'Run `openpost backup --verify` after upgrading.',
		'Migration 0142 adds an index to posts.',
		'Moved helpers to `apps/server/internal/media`.',
		'Sped up local verification, CI caching and release builds.',
		'The SDK uses `client.posts`, `upsertVariants`, `deleteVariant` and `Post`.',
		'Registration accepts the standard `grant_types` and `response_types` fields.',
		'Support `mention_policy: "everyone"` for Discord bots.',
		'Sign-in retries with `override_default_response_type=true`.',
		'Instances that already use X OAuth 1.0a move each connected X account to OAuth 2.0.'
	])('treats %s as operator-only', (item) => {
		expect(isOperatorItem(item)).toBe(true);
	});

	it.each([
		'Post previews hide `https://` and shorten long links.',
		'A workflow **Create draft** step with no destinations now fails.',
		'Mention `@everyone` or `@here` from the composer.',
		'Polish is now an interface language.',
		'X retires OAuth 1.0a on January 31, 2027.',
		'Uploaded videos can be seeked and play in Safari.'
	])('keeps %s visible', (item) => {
		expect(isOperatorItem(item)).toBe(false);
	});

	it('recognises operator section titles', () => {
		expect(
			['Upgrade notes', 'Operators', 'Self-hosting', 'CI/CD', 'Documentation'].every(
				isOperatorGroup
			)
		).toBe(true);
		expect(['Added', 'Changed', 'Fixed', 'Security', 'Removed'].some(isOperatorGroup)).toBe(false);
	});
});

describe('presentRelease', () => {
	it('leads with New, Improved, Fixed and moves operator notes aside', () => {
		const view = presentRelease(
			[
				{ title: 'Fixed', items: ['Fix one.', 'Fix two.'] },
				{ title: 'Upgrade notes', items: ['Back up first.'] },
				{ title: 'Changed', items: ['Faster sign-in.'] },
				{ title: 'Added', items: ['Polish.', 'Set `X_CLIENT_ID` to connect X.'] }
			],
			3
		);
		expect(view.lead.map((group) => [group.kind, group.items.map(plainText)])).toEqual([
			['New', ['Polish.']],
			['Improved', ['Faster sign-in.']],
			['Fixed', ['Fix one.']]
		]);
		expect(view.more.map((group) => group.items.map(plainText))).toEqual([['Fix two.']]);
		expect(view.userTotal).toBe(4);
		expect(view.operatorTotal).toBe(2);
		expect(view.operator.map((group) => group.kind)).toEqual(['New', 'Upgrade notes']);
	});
});

describe('highlight choice', () => {
	it.each([
		'Post previews now show links, hashtags and mentions the way each network does.',
		'Polish is now an interface language.'
	])('offers %s as a highlight', (item) => {
		expect(readsPlain(parseInline(item))).toBe(true);
	});

	it.each([
		'X OAuth 2.0 accounts refresh their rotating tokens automatically.',
		'Provider settings can declare nested toggles and provider notices.',
		'Post previews hide `https://` and shorten long links.',
		'The HTTP API returns each post with its variants.'
	])('keeps %s out of the highlights', (item) => {
		expect(readsPlain(parseInline(item))).toBe(false);
	});
});

describe('product news', () => {
	it.each([
		'Every documentation page ends with "Was this page helpful?", a prefilled "Report a problem" link for that page, and "Edit this page".',
		'The docs now have a search box.',
		'The help centre explains how to connect Instagram.',
		'The self-hosting guides include a prompt to hand to a coding agent.',
		'The changelog page groups notes by month.',
		'The marketing site lists every channel.',
		'Developers can preview webhooks locally.'
	])('keeps %s out of the highlights', (item) => {
		expect(isHighlight(parseInline(item))).toBe(false);
	});

	it.each([
		'Polish is now an interface language.',
		'The composer guides you through TikTok posting rules.',
		'Link cards show the linked page title and image.',
		'Videos in post previews now play.'
	])('offers %s as a highlight', (item) => {
		expect(isHighlight(parseInline(item))).toBe(true);
	});
});
