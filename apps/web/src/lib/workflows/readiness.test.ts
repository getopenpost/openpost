import { describe, expect, it } from 'vitest';
import type { SocialAccount } from '#lib/api/client.ts';
import type { Definition, Step } from './api';
import { AI_SETUP_URL, describeRunError, workflowReadiness } from './readiness';

const step = (id: string, kind: Step['kind'], accounts: string[] = []): Step => ({
	id,
	kind,
	name: id,
	inputs: { account_ids: { literal: accounts } }
});
// SAFETY: readiness reads only `id` and `is_active` from an account.
const account = (id: string, active: boolean) => ({ id, is_active: active }) as SocialAccount;

describe('workflow readiness', () => {
	const definition: Definition = {
		schema: 1,
		source: { kind: 'rss', url: 'https://example.com/feed' },
		steps: [
			{
				...step('decide', 'ai_decision'),
				then: [step('build', 'build_draft', ['x', 'gone'])],
				else: [step('draft', 'create_draft', ['linkedin'])]
			}
		]
	};

	it('flags AI steps and unconnected accounts, including inside branches', () => {
		const items = workflowReadiness(definition, {
			aiAvailable: false,
			accounts: [account('x', true), account('linkedin', false)]
		});
		expect(items.map((item) => [item.node, item.fix.href])).toEqual([
			['decide', AI_SETUP_URL],
			['build', AI_SETUP_URL],
			['build', '/accounts'],
			['draft', '/accounts']
		]);
	});

	it('reports nothing until the server says AI is unavailable', () => {
		expect(
			workflowReadiness(definition, {
				accounts: [account('x', true), account('gone', true), account('linkedin', true)]
			})
		).toEqual([]);
	});
});

describe('run errors', () => {
	it('explains a missing AI provider and links to the setup guide', () => {
		const described = describeRunError('configure an AI provider before using Build draft');
		expect(described.fix?.href).toBe(AI_SETUP_URL);
		expect(described.message).not.toMatch(/^configure/);
	});

	it('writes unknown server failures as a sentence', () => {
		expect(describeRunError('feed returned status 500')).toEqual({
			message: 'Feed returned status 500.'
		});
	});
});
