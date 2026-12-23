import { describe, expect, it } from 'vitest';
import type { Definition, Step } from './api';
import { workflowSentence } from './sentence';

const accounts = [
	{ id: 'li', platform: 'linkedin' },
	{ id: 'th', platform: 'threads' },
	{ id: 'bs', platform: 'bluesky' }
];
const step = (id: string, kind: Step['kind'], inputs: Step['inputs'] = {}): Step => ({
	id,
	kind,
	name: id,
	inputs
});
const say = (source: Definition['source'], steps: Step[]) =>
	workflowSentence({ schema: 1, source, steps }, accounts);

describe('workflowSentence', () => {
	it('names the networks and leaves out steps that only shape data', () => {
		expect(
			say({ kind: 'rendition_published', account_ids: ['li'] }, [
				step('shorten', 'text'),
				step('draft', 'create_draft', { account_ids: { literal: ['th', 'bs'] } }),
				step('review', 'approval')
			])
		).toBe(
			'When a post is published on LinkedIn, draft a post for Threads and Bluesky and wait for your approval.'
		);
	});

	it('describes work inside branches once', () => {
		const router = step('router', 'ai_router');
		router.routes = ['a', 'b'].map((id) => ({
			id,
			label: id,
			description: '',
			steps: [step(`draft-${id}`, 'create_draft')]
		}));
		expect(say({ kind: 'github_release', repository: 'acme/app' }, [router])).toBe(
			'When acme/app has a new release, let AI decide what to do and draft a post.'
		);
	});

	it('says when nothing follows the trigger', () => {
		expect(say({ kind: 'interval', interval_minutes: 10080 }, [])).toBe(
			'Every week. No steps yet.'
		);
	});
});
