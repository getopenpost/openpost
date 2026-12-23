import { describe, expect, it } from 'vitest';
import type { PublicationReview, Today } from '@openpost/query-catalog';
import type { SocialAccount } from '#lib/api/client.ts';
import type { Publication } from '../publications/post-item.ts';
import { needs, type WaitingConversation } from './needs-you.ts';

const now = Date.parse('2026-12-23T10:00:00Z');
type Person = NonNullable<NonNullable<Today['waiting']>['items']>[number];

const post = (id: string, fields: Partial<Publication>) =>
	// SAFETY: the list reads only these fields of a post.
	({
		id,
		workspace_id: 'ws',
		title: id,
		source_text: id,
		status: 'scheduled',
		created_at: '2026-12-20T10:00:00Z',
		updated_at: '2026-12-20T10:00:00Z',
		renditions: [],
		...fields
	}) as Publication;
const account = (id: string, fields: Partial<SocialAccount> = {}) =>
	// SAFETY: the list reads only whether an account still works.
	({ id, platform: 'x', is_active: true, ...fields }) as SocialAccount;
// SAFETY: the list reads only who is waiting.
const ana = { id: 'ana' } as Person;
// SAFETY: the list reads only which conversation waits.
const rui = { id: 'rui' } as WaitingConversation;
// SAFETY: the list reads only which request this is and for which post.
const request = { id: 'r1', epoch: 2, publication_id: 'asked' } as PublicationReview;

function list(fields: Partial<Today>, options: Partial<Parameters<typeof needs>[0]> = {}) {
	return needs({
		today: {
			timezone: 'UTC',
			days: [],
			failed: { posts: [], total: 0 },
			week: { sent: { value: 0, daily: [] } },
			...fields
		},
		accounts: [],
		reviews: [],
		canEdit: true,
		canManageAccounts: true,
		requiresReview: false,
		now,
		...options
	}).map(({ key }) => key);
}

describe('what needs someone', () => {
	it('puts what stops posts first and old failures last', () => {
		const keys = list(
			{
				failed: {
					posts: [
						post('old', { status: 'failed' }),
						post('fresh', { status: 'failed', updated_at: '2026-12-23T08:00:00Z' })
					],
					total: 2
				},
				waiting: { items: [ana], total: 1 },
				chats: { items: [rui], total: 1 }
			},
			{ accounts: [account('live'), account('stopped', { is_active: false })] }
		);
		expect(keys).toEqual([
			'failed:fresh:2026-12-23T08:00:00Z',
			'account:stopped',
			'reply:ana',
			'message:rui',
			'failed:old:2026-12-20T10:00:00Z'
		]);
	});

	it('names what holds back a post that is still to come today', () => {
		const days = [
			{
				date: '2026-12-23',
				starts_at: '2026-12-23T00:00:00Z',
				ends_at: '2026-12-24T00:00:00Z',
				free_times: [],
				posts: [
					post('ready', { scheduled_at: '2026-12-23T12:00:00Z' }),
					post('planned', { scheduled_at: '2026-12-23T12:00:00Z', status: 'draft' }),
					post('asked', { scheduled_at: '2026-12-23T13:00:00Z', review_state: 'pending' }),
					post('refused', {
						scheduled_at: '2026-12-23T14:00:00Z',
						review_state: 'changes_requested'
					}),
					post('gone', { scheduled_at: '2026-12-23T08:00:00Z', status: 'draft' })
				]
			}
		];
		expect(list({ days })).toEqual([
			'blocked:planned:schedule',
			'blocked:asked:approval',
			'blocked:refused:changes'
		]);
		// Someone who is asked to approve a post sees it once, as their own answer to give.
		expect(list({ days }, { reviews: [request] })).toEqual([
			'blocked:planned:schedule',
			'blocked:refused:changes',
			'review:r1:2'
		]);
	});

	it('leaves out what someone without the permission cannot do', () => {
		expect(
			list(
				{ failed: { posts: [post('old', { status: 'failed' })], total: 1 } },
				{
					canEdit: false,
					canManageAccounts: false,
					accounts: [account('stopped', { is_active: false })]
				}
			)
		).toEqual([]);
	});
});
