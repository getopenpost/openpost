import { describe, expect, it } from 'vitest';
import { blockedBy, permissionHelp } from './permission-help';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const chrome = `${MAC} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36`;
const safari = `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15`;
const firefox = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0';
const iphone =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';

describe('permission help', () => {
	it('tells a browser block from an operating system block', () => {
		expect(blockedBy(new DOMException('Permission denied', 'NotAllowedError'))).toBe('site');
		expect(blockedBy(new DOMException('Permission denied by system', 'NotAllowedError'))).toBe(
			'system'
		);
	});

	it('names the place to change in each browser', () => {
		expect(permissionHelp('site', chrome)).toContain('left of the address');
		expect(permissionHelp('site', safari)).toContain('Safari menu');
		expect(permissionHelp('site', firefox)).toContain('address bar');
		expect(permissionHelp('system', chrome)).toContain('System Settings');
		expect(permissionHelp('system', firefox)).toContain('Windows');
		expect(permissionHelp('system', iphone)).not.toContain('System Settings');
	});
});
