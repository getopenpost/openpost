import { expect, test } from 'vitest';
import { load } from './+page.ts';

const open = (address: string) => {
	try {
		load({ url: new URL(address, 'https://app.example.com') });
		return null;
	} catch (redirected) {
		return redirected;
	}
};

test('a link from an old email opens that post and keeps its workspace', () => {
	expect(open('/publications?publication=pub_1&workspace_id=ws_2')).toMatchObject({
		location: '/publications/pub_1?workspace_id=ws_2'
	});
	expect(open('/publications?status=failed')).toBeNull();
});
