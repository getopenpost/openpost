import { describe, expect, it } from 'vitest';
import { accountPublishingReadiness } from './account-publishing-readiness.ts';

const ok = { state: 'healthy', publishable: true };
const reconnect = {
	state: 'reconnect_required',
	publishable: false,
	blockers: [{ code: 'authorization_expired' }]
};
const unsupported = { state: 'unsupported', publishable: false };

describe('accountPublishingReadiness', () => {
	it('keeps healthy accounts silent and reports known problems per account', () => {
		const result = accountPublishingReadiness({
			providers: [
				{
					profiles: [{ social_account_id: 'a', immediate: ok, scheduled: ok }]
				},
				{
					profiles: [
						{
							social_account_id: 'b',
							immediate: reconnect,
							scheduled: reconnect
						},
						{ social_account_id: 'c', immediate: ok, scheduled: unsupported }
					]
				}
			]
		});
		expect([...result.keys()]).toEqual(['b']);
		expect(result.get('b')?.immediate).toMatchObject({
			state: 'reconnect_required',
			action: 'reconnect'
		});
	});

	it('treats an operation as fine when any output profile can publish', () => {
		const result = accountPublishingReadiness({
			providers: [
				{
					profiles: [
						{
							social_account_id: 'a',
							immediate: reconnect,
							scheduled: unsupported
						},
						{ social_account_id: 'a', immediate: ok, scheduled: ok }
					]
				}
			]
		});
		expect(result.size).toBe(0);
	});
});
