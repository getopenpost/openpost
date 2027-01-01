import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	externalHref,
	fileHref,
	navigateTo,
	openExternal,
	openExternalWhenReady,
	ownPath
} from './leave-app';
import { UserFacingError } from './errors';

const hostile = [
	'javascript:alert(1)',
	'JaVaScRiPt:alert(1)',
	'  javascript:alert(1)',
	'\u0001javascript:alert(1)',
	'java\tscript:alert(1)',
	'java\nscript:alert(1)',
	'java\r\nscript:alert(1)',
	'\n\tjavascript:alert(1)',
	'javascript&colon;alert(1)',
	'javascript%3Aalert(1)',
	'javascript://example.com/%0aalert(1)',
	'data:text/html,<script>alert(1)</script>',
	'vbscript:msgbox(1)',
	'blob:https://openpost.test/id',
	'file:///etc/passwd',
	'about:blank',
	'//evil.example',
	'\\\\evil.example',
	'/\\evil.example',
	'/\t/evil.example',
	'https://openpost.test@evil.example/',
	'https://user:password@example.com/',
	'https://',
	'https:example.com',
	'https:/example.com',
	'https:///',
	'//:',
	'/\\:',
	'example.com/post',
	''
];

const ordinary = [
	'https://example.com/post/1?a=1&b=2#part',
	'HTTPS://example.com/',
	'http://192.168.1.10:8080/post',
	'https://münchen.example/beitrag'
];

describe('leaving the app', () => {
	const assign = vi.fn();
	const replace = vi.fn();
	const open = vi.fn();
	beforeEach(() => {
		vi.stubGlobal('window', {
			location: { origin: 'https://openpost.test', assign, replace },
			open
		});
	});
	afterEach(() => vi.clearAllMocks());

	it.each(hostile)('never follows %j', async (address) => {
		expect(externalHref(address)).toBeUndefined();
		expect(() => navigateTo(address)).toThrow(UserFacingError);
		expect(() => navigateTo(address, { replace: true })).toThrow(UserFacingError);
		openExternal(address);
		expect(assign).not.toHaveBeenCalled();
		expect(replace).not.toHaveBeenCalled();
		expect(open).not.toHaveBeenCalled();
	});

	it.each(ordinary)('follows %j as written', (address) => {
		expect(externalHref(address)).toBe(address);
		navigateTo(address);
		expect(assign).toHaveBeenCalledWith(address);
		openExternal(address);
		expect(open).toHaveBeenCalledWith(address, '_blank', 'noopener,noreferrer');
	});

	it('drops the spaces around an address', () => {
		expect(externalHref(' \n https://example.com/post\t')).toBe('https://example.com/post');
	});

	it('follows its own paths', () => {
		navigateTo('/login?next=%2Fcalendar', { replace: true });
		expect(replace).toHaveBeenCalledWith('/login?next=%2Fcalendar');
	});

	it('hands the router only addresses of this server', () => {
		expect(ownPath('/calendar?view=week')).toBe('/calendar?view=week');
		expect(ownPath(new URL('https://openpost.test//x'))).toBe('https://openpost.test//x');
		for (const other of [
			...hostile,
			new URL('https://evil.example/calendar'),
			new URL('blob:https://openpost.test/id'),
			new URL('javascript:alert(1)')
		])
			expect(() => ownPath(other), String(other)).toThrow(UserFacingError);
	});

	it('closes the waiting tab when the address is unsafe', async () => {
		const tab = { close: vi.fn(), opener: {}, location: { replace: vi.fn() } };
		open.mockReturnValue(tab);
		await expect(openExternalWhenReady(Promise.resolve('javascript:alert(1)'))).rejects.toThrow(
			UserFacingError
		);
		expect(tab.close).toHaveBeenCalled();
		expect(tab.location.replace).not.toHaveBeenCalled();

		await openExternalWhenReady(Promise.resolve('https://example.com/pay'));
		expect(tab.opener).toBeNull();
		expect(tab.location.replace).toHaveBeenCalledWith('https://example.com/pay');
	});

	it('downloads only files made here', () => {
		expect(fileHref('blob:https://openpost.test/id')).toBe('blob:https://openpost.test/id');
		expect(fileHref('javascript:alert(1)')).toBeUndefined();
	});
});
