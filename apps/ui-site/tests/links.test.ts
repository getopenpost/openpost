import { defaultTheme } from '@openpost/ui/themes/builtins/default';
import { readThemeText, writeThemeCode, writeThemeFile } from '@openpost/ui/themes/transfer';
import { describe, expect, test } from 'bun:test';
import { openPostLink, readHash, webOrigin } from '../src/lib/theme/links.ts';

test.each([
	['openpost.example.com', 'https://openpost.example.com'],
	[' https://openpost.example.com:8443/settings?tab=theme ', 'https://openpost.example.com:8443'],
	['localhost:8080', 'http://localhost:8080'],
	['localhost.example.org', 'https://localhost.example.org'],
	['127.0.0.1:8080', 'http://127.0.0.1:8080'],
	['https://openpost.example.com@wrong.example', undefined],
	['https:/missing-slash.example', undefined],
	['//missing-protocol.example', undefined],
	['mailto:person@example.com', undefined],
	['javascript:alert(1)', undefined],
	['ftp://example.com', undefined],
	['', undefined]
])('server address %s', (typed, origin) => {
	expect(webOrigin(typed)).toBe(origin);
});

describe('a theme in a link', () => {
	test('opens settings with the theme after the #, where no server sees it', async () => {
		const link = new URL(await openPostLink(defaultTheme, 'https://app.openpo.st', 'theme_1'));
		expect(link.pathname + link.search).toBe('/settings?tab=appearance');
		expect(new URLSearchParams(link.hash.slice(1)).get('id')).toBe('theme_1');
		const { theme } = await readThemeText(link.href);
		expect(theme.schemes).toEqual(defaultTheme.schemes);
	});

	test('knows which workspace theme it is a copy of', async () => {
		const code = await writeThemeCode(defaultTheme);
		const from = encodeURIComponent('https://openpost.example.com');
		const read = await readHash(`#theme=${code}&from=${from}&id=theme_1`);
		expect(read?.home).toEqual({ origin: 'https://openpost.example.com', themeID: 'theme_1' });
	});

	test('forgets where it came from when that is not a web address', async () => {
		const code = await writeThemeCode(defaultTheme);
		const read = await readHash(`#theme=${code}&from=javascript:alert(1)&id=theme_1`);
		expect(read?.file.theme.name).toBe(defaultTheme.name);
		expect(read?.home).toBeUndefined();
	});
});

test('a pasted file is read as a theme too', async () => {
	const { theme } = await readThemeText(writeThemeFile({ theme: defaultTheme, fonts: [] }));
	expect(theme.name).toBe(defaultTheme.name);
});
