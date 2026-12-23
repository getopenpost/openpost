import type { SocialAccount } from '@openpost/query-catalog';
import { z } from 'zod';
import { getLocaleTag } from '#lib/i18n.ts';
import { getPlatformName } from '#lib/utils.ts';
import { m } from '#lib/paraglide/messages.js';
import type { Definition, Step } from './api';
import { intervalLabel } from './catalog';
import { stepLocations } from './operations';

type NamedAccount = Pick<SocialAccount, 'id' | 'platform'>;
const ids = z.array(z.string()).catch([]);
const text = z.string().catch('');

function joined(items: string[]): string {
	return new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format([...new Set(items)]);
}

function networks(accountIDs: string[], accounts: NamedAccount[]): string {
	return joined(
		accountIDs.flatMap((id) => {
			const account = accounts.find((item) => item.id === id);
			return account ? [getPlatformName(account.platform)] : [];
		})
	);
}

function host(value: string | undefined): string {
	return value && URL.canParse(value) ? new URL(value).host : '';
}

function triggerClause(source: Definition['source'], accounts: NamedAccount[]): string {
	switch (source.kind) {
		case 'interval':
			return intervalLabel(source.interval_minutes ?? 1440);
		case 'github_release':
			return source.repository
				? m.workflows_when_release_from({ repository: source.repository })
				: m.workflows_when_release();
		case 'rss': {
			const from = host(source.url);
			return from ? m.workflows_when_article_from({ site: from }) : m.workflows_when_article();
		}
		case 'publication_created':
			return m.workflows_when_post_created();
		case 'rendition_published': {
			const on = networks(source.account_ids ?? [], accounts);
			return on ? m.workflows_when_published_on({ networks: on }) : m.workflows_when_published();
		}
		case 'rendition_failed':
			return m.workflows_when_post_fails();
		case 'comment_received':
			return source.keywords?.length
				? m.workflows_when_comment_says({ keywords: joined(source.keywords) })
				: m.workflows_when_comment();
		default:
			return m.workflows_when_manual();
	}
}

/** What a step does for the reader. Steps that only shape data return nothing. */
function stepClause(step: Step, accounts: NamedAccount[]): string {
	const inputs = step.inputs ?? {};
	switch (step.kind) {
		case 'create_draft':
		case 'build_draft': {
			const on = networks(ids.parse(inputs.account_ids?.literal), accounts);
			return on ? m.workflows_does_draft_for({ networks: on }) : m.workflows_does_draft();
		}
		case 'ai_text':
			return m.workflows_does_write();
		case 'ai_router':
		case 'ai_decision':
			return m.workflows_does_decide();
		case 'condition':
			return m.workflows_does_check();
		case 'approval':
			return m.workflows_does_approval();
		case 'schedule':
			return m.workflows_does_schedule();
		case 'wait':
			return m.workflows_does_wait();
		case 'reply':
			return m.workflows_does_follow_up();
		case 'comment_reply':
			return inputs.delivery?.literal === 'review'
				? m.workflows_does_reply_review()
				: m.workflows_does_reply();
		case 'private_comment_reply':
			return m.workflows_does_private_reply();
		case 'comment_handoff':
			return m.workflows_does_handoff();
		case 'read_feed': {
			const from = host(text.parse(inputs.url?.literal));
			return from ? m.workflows_does_read({ site: from }) : m.workflows_does_read_feed();
		}
		case 'http_request': {
			const from = host(text.parse(inputs.url?.literal));
			return from ? m.workflows_does_call({ site: from }) : m.workflows_does_call_api();
		}
		case 'metrics':
			return m.workflows_does_metrics();
		case 'link_report':
			return m.workflows_does_link_report();
		case 'create_tracked_link':
			return m.workflows_does_tracked_link();
		default:
			return '';
	}
}

/** Says what a workflow does in one sentence, leaving out steps that only shape data. */
export function workflowSentence(definition: Definition, accounts: NamedAccount[] = []): string {
	const trigger = triggerClause(definition.source, accounts);
	const clauses = [...stepLocations(definition.steps)]
		.map(({ step }) => stepClause(step, accounts))
		.filter(Boolean);
	return clauses.length
		? m.workflows_sentence({ trigger, steps: joined(clauses) })
		: m.workflows_sentence_empty({ trigger });
}
