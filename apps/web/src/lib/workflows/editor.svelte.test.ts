import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import Editor from './editor.svelte';
import type { Workflow, Run } from './api';
import '../../routes/layout.css';

declare module 'vitest/browser' {
	interface BrowserCommands {
		dragPointer(
			selector: string,
			dx: number,
			dy: number,
			options?: { cancel?: boolean }
		): Promise<void>;
	}
}

const initial: Workflow = {
	id: 'sample-json',
	workspace_id: 'workspace-a',
	name: 'Sample JSON audit',
	description: '',
	enabled: false,
	revision: 1,
	published_revision: 0,
	created_at: '2026-10-02T00:00:00Z',
	updated_at: '2026-10-02T00:00:00Z',
	definition: {
		schema: 1,
		source: { kind: 'manual' },
		steps: [
			{
				id: 'parse',
				name: 'Parse sample',
				kind: 'parse_json',
				inputs: { text: { reference: 'source.body' } }
			}
		]
	}
};
const workspace: Workspace = {
	id: 'workspace-a',
	name: 'Audit',
	avatar_url: '',
	color: '#f97316',
	created_at: initial.created_at,
	organization_id: '',
	organization_name: '',
	organization_role: 'owner',
	role: 'admin',
	can_edit: true,
	can_connect: true,
	can_approve: true,
	sso_required: false,
	sso_authenticated: true,
	sso_identity_linked: true,
	review_only_access: false
};
let run: Run;
let post: MockInstance<typeof client.POST>;

beforeEach(() => {
	queryClient.clear();
	localStorage.clear();
	workspaceCtx.currentWorkspace = workspace;
	run = {
		id: 'run',
		workspace_id: initial.workspace_id,
		workflow_id: initial.id,
		workflow_name: initial.name,
		workflow_revision: 1,
		revision: 1,
		created_at: initial.created_at,
		updated_at: initial.updated_at,
		definition: initial.definition,
		mode: 'preview',
		state: 'succeeded',
		source: {},
		steps: []
	};
	// SAFETY: This public transport fixture returns the declared run or workflow-run list; no other GET is used by these cases.
	vi.spyOn(client, 'GET').mockImplementation(
		async (path) =>
			({
				data: path === '/workflow-runs/{id}' ? run : [],
				response: new Response()
			}) as never
	);
	// SAFETY: Both tested POST operations return WorkflowRun; the complete fixture above satisfies that contract.
	post = vi
		.spyOn(client, 'POST')
		.mockResolvedValue({ data: run, response: new Response() } as never);
});

function renderEditor(workflow = initial) {
	return render(
		Editor,
		{ initial: workflow, accounts: [], connections: [] },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

async function openHistory(summary = run) {
	// SAFETY: Both history endpoints return typed Run fixtures. A stale summary may precede the detail.
	vi.mocked(client.GET).mockImplementation(
		async (path) =>
			({
				data: path === '/workflow-run-summaries' ? [summary] : run,
				response: new Response()
			}) as never
	);
	const screen = await renderEditor();
	await screen.getByRole('tab', { name: 'Runs', exact: true }).click();
	return screen;
}

async function openLayout(workflow = initial) {
	const screen = await renderEditor(workflow);
	screen.container.style.height = '850px';
	const node = screen.container.querySelector<HTMLElement>('.svelte-flow__node[data-id="parse"]')!;
	await expect.element(node).toBeVisible();
	await expect
		.poll(() => {
			const viewport = screen.container.querySelector<HTMLElement>('.svelte-flow__viewport')!;
			return new DOMMatrixReadOnly(viewport.style.transform).m42;
		})
		.not.toBe(0);
	return { screen, node };
}

function nodePosition(node: HTMLElement) {
	const transform = new DOMMatrixReadOnly(node.style.transform);
	return { x: transform.m41, y: transform.m42 };
}

async function focusCanvasNode(node: HTMLElement) {
	for (let count = 0; document.activeElement !== node && count < 40; count++) {
		await userEvent.keyboard('{Tab}');
	}
	expect(document.activeElement).toBe(node);
}

it.each(['blur', 'pointercancel', 'hidden', 'Escape'])(
	'cancels a node drag on %s without recording an undo step',
	async (reason) => {
		await page.viewport(1280, 900);
		const { screen, node } = await openLayout();
		const before = nodePosition(node);
		let moved = false;
		const interrupt = (event: MouseEvent) => {
			if (moved || !event.buttons || nodePosition(node).x === before.x) return;
			moved = true;
			if (reason === 'blur') window.dispatchEvent(new Event('blur'));
			if (reason === 'hidden') {
				const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
				document.dispatchEvent(new Event('visibilitychange'));
				hidden.mockRestore();
			}
			if (reason === 'pointercancel')
				node.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 }));
		};
		window.addEventListener('mousemove', interrupt, true);
		try {
			await commands.dragPointer('.svelte-flow__node[data-id="parse"]', 110, 75, {
				cancel: reason === 'Escape'
			});
			expect(moved).toBe(true);
			await expect.poll(() => nodePosition(node), { timeout: 800 }).toEqual(before);
			await expect
				.element(screen.getByRole('button', { name: 'Undo', exact: true }))
				.toBeDisabled();
		} finally {
			window.removeEventListener('mousemove', interrupt, true);
		}
	}
);

it('cancels a connection without opening the step picker when Escape interrupts the drag', async () => {
	await page.viewport(1280, 900);
	await openLayout();
	await commands.dragPointer(
		'.svelte-flow__node[data-id="parse"] .svelte-flow__handle.source',
		100,
		80,
		{ cancel: true }
	);
	expect(document.querySelector('[role="dialog"]')).toBeNull();
	expect(document.querySelector('.svelte-flow__connection')).toBeNull();
});

it('retains pointer placement locally on reopen without saving authored workflow content', async () => {
	await page.viewport(1280, 900);
	const put = vi.spyOn(client, 'PUT');
	const { screen, node } = await openLayout();
	const baseline = nodePosition(node);
	await commands.dragPointer('.svelte-flow__node[data-id="parse"]', 60, 50);
	await expect.poll(() => nodePosition(node)).not.toEqual(baseline);
	const moved = nodePosition(node);
	await screen.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect.poll(() => nodePosition(node)).toEqual(baseline);
	await screen.getByRole('button', { name: 'Redo', exact: true }).click();
	await expect.poll(() => nodePosition(node)).toEqual(moved);
	await userEvent.keyboard('{Control>}s{/Control}');
	expect(put).not.toHaveBeenCalled();
	await screen.unmount();
	const reopened = await openLayout();
	await expect.poll(() => nodePosition(reopened.node)).toEqual(moved);
	await reopened.screen.getByRole('button', { name: 'Organize', exact: true }).click();
	const organizedNode = () =>
		reopened.screen.container.querySelector<HTMLElement>('.svelte-flow__node[data-id="parse"]')!;
	await expect.poll(() => nodePosition(organizedNode())).toEqual(baseline);
	await reopened.screen.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect.poll(() => nodePosition(organizedNode())).toEqual(moved);
	await reopened.screen.getByRole('button', { name: 'Redo', exact: true }).click();
	await expect.poll(() => nodePosition(organizedNode())).toEqual(baseline);
	await reopened.screen.unmount();
	const organized = await openLayout();
	await expect.poll(() => nodePosition(organized.node)).toEqual(baseline);
	expect(put).not.toHaveBeenCalled();
});

it.each([390, 1280])(
	'records keyboard placement in local Undo history and retains it at %ipx',
	async (width) => {
		await page.viewport(width, 900);
		const put = vi.spyOn(client, 'PUT');
		const { screen, node } = await openLayout();
		const baseline = nodePosition(node);
		await focusCanvasNode(node);
		await userEvent.keyboard('{Enter}{ArrowRight}');
		await expect.poll(() => nodePosition(node)).toEqual({ x: baseline.x + 5, y: baseline.y });
		await userEvent.keyboard('{ArrowDown}');
		const moved = { x: baseline.x + 5, y: baseline.y + 5 };
		await expect.poll(() => nodePosition(node)).toEqual(moved);
		if (width === 1280)
			await expect.element(screen.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => nodePosition(node)).toEqual({ x: baseline.x + 5, y: baseline.y });
		await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		await expect.poll(() => nodePosition(node)).toEqual(moved);
		await userEvent.keyboard('{Tab}{ArrowLeft}');
		await expect.poll(() => nodePosition(node)).toEqual({ x: baseline.x, y: baseline.y + 5 });
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => nodePosition(node)).toEqual(moved);
		await screen.unmount();
		const reopened = await openLayout();
		await expect.poll(() => nodePosition(reopened.node)).toEqual(moved);
		await expect
			.element(reopened.screen.getByText('Saved in this browser', { exact: true }))
			.toBeVisible();
		expect(put).not.toHaveBeenCalled();
	}
);

it('keeps positions scoped to the owning workflow and workspace', async () => {
	await page.viewport(1280, 900);
	const { screen, node } = await openLayout();
	const baseline = nodePosition(node);
	await focusCanvasNode(node);
	await userEvent.keyboard('{Enter}{ArrowRight}');
	const moved = { x: baseline.x + 5, y: baseline.y };
	await expect.poll(() => nodePosition(node)).toEqual(moved);
	await screen.unmount();
	const other = await openLayout({ ...initial, id: 'other-workflow' });
	await expect.poll(() => nodePosition(other.node)).toEqual(baseline);
	await other.screen.unmount();
	workspaceCtx.currentWorkspace = { ...workspace, id: 'workspace-b' };
	const otherWorkspace = await openLayout({
		...initial,
		workspace_id: 'workspace-b'
	});
	await expect.poll(() => nodePosition(otherWorkspace.node)).toEqual(baseline);
	await otherWorkspace.screen.unmount();
	workspaceCtx.currentWorkspace = workspace;
	const original = await openLayout();
	await expect.poll(() => nodePosition(original.node)).toEqual(moved);
});
afterEach(() => {
	queryClient.clear();
	workspaceCtx.currentWorkspace = null;
	vi.restoreAllMocks();
});

async function openSample(workflow = initial) {
	const screen = await renderEditor(workflow);
	await screen.getByRole('button', { name: 'Test data', exact: true }).click();
	return page.getByRole('dialog', { name: 'Run manually', exact: true });
}

it.each([{ width: 320, scheme: 'dark' }])(
	'reports malformed sample JSON before node variables at $width in $scheme and recovers',
	async ({ width, scheme }) => {
		await page.viewport(width, 900);
		document.documentElement.classList.toggle('dark', scheme === 'dark');
		const dialog = await openSample();
		const { left, right } = dialog.element().getBoundingClientRect();
		expect(left).toBeGreaterThanOrEqual(0);
		expect(right).toBeLessThanOrEqual(width);
		const sample = dialog.getByRole('textbox', { name: 'Sample input (JSON)' });
		await sample.fill('{bad');
		await dialog.getByRole('button', { name: 'Run preview', exact: true }).last().click();
		await expect.element(page.getByRole('alert')).toHaveTextContent('Enter valid JSON.');
		await expect.element(sample).toHaveValue('{bad');
		await expect.element(sample).toHaveFocus();
		await expect.element(sample).toHaveAttribute('aria-invalid', 'true');
		await expect.element(sample).toHaveAttribute('aria-describedby', 'workflow-inspector-error');
		expect(post).not.toHaveBeenCalled();
		const value = {
			body: '{"ok":true}',
			count: 7,
			enabled: false,
			nullable: null,
			values: ['é', 2]
		};
		await sample.fill(JSON.stringify(value));
		await dialog.getByRole('button', { name: 'Run preview', exact: true }).last().click();
		expect(post).toHaveBeenCalledExactlyOnceWith('/workflows/{id}/runs', {
			params: {
				query: { workspace_id: initial.workspace_id },
				path: { id: initial.id }
			},
			body: { expected_revision: 1, mode: 'preview', source: value }
		});
	}
);

/** From the trigger's test data to the first step, inside the workspace. */
async function moveToParse() {
	await page.getByRole('button', { name: 'Next step: Parse sample', exact: true }).click();
	await expect
		.element(page.getByRole('dialog', { name: 'Parse sample', exact: true }))
		.toBeVisible();
}
const testStep = () => page.getByRole('button', { name: 'Test this step', exact: true });

it('takes a rejected node test back to its sample data without substituting an empty source', async () => {
	await page.viewport(1280, 900);
	const dialog = await openSample();
	const sample = dialog.getByRole('textbox', { name: 'Sample input (JSON)' });
	await sample.fill('{bad');
	await moveToParse();
	await testStep().click();
	expect(post).not.toHaveBeenCalled();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Enter valid JSON.');
	const reopened = page.getByRole('textbox', { name: 'Sample input (JSON)' });
	await expect.element(reopened).toHaveFocus();
	const value = { body: '{"ok":true}', missing: null };
	await reopened.fill(JSON.stringify(value));
	await moveToParse();
	await testStep().click();
	expect(post).toHaveBeenCalledExactlyOnceWith('/workflows/{id}/test-node', {
		params: {
			query: { workspace_id: initial.workspace_id },
			path: { id: initial.id }
		},
		body: { expected_revision: 1, step_id: 'parse', data: { source: value } }
	});
});

it.each([{ value: 7 }, { value: null }, { value: [true, 'é', { value: null }] }])(
	'preserves valid node-test JSON $value while previews require an object',
	async ({ value }) => {
		await page.viewport(1280, 900);
		const workflow: Workflow = {
			...initial,
			definition: {
				...initial.definition,
				steps: [
					{
						id: 'parse',
						name: 'Parse sample',
						kind: 'parse_json',
						inputs: { text: { literal: '{"ok":true}' } }
					}
				]
			}
		};
		run.definition = workflow.definition;
		run.mode = 'test';
		const dialog = await openSample(workflow);
		const sample = dialog.getByRole('textbox', { name: 'Sample input (JSON)' });
		await sample.fill(JSON.stringify(value));
		await dialog.getByRole('button', { name: 'Run preview', exact: true }).click();
		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent('Sample data must be a JSON object.');
		await expect.element(sample).toHaveFocus();
		await expect.element(sample).toHaveAttribute('aria-invalid', 'true');
		expect(post).not.toHaveBeenCalled();
		await moveToParse();
		await testStep().click();
		expect(post).toHaveBeenCalledExactlyOnceWith('/workflows/{id}/test-node', {
			params: {
				query: { workspace_id: initial.workspace_id },
				path: { id: initial.id }
			},
			body: { expected_revision: 1, step_id: 'parse', data: { source: value } }
		});
	}
);

it.each([320, 1280])(
	'updates the saved-run card from the selected newer run at %ipx',
	async (width) => {
		await page.viewport(width, 900);
		const queued: Run = { ...run, mode: 'test', state: 'queued', revision: 1 };
		run = { ...queued, state: 'succeeded', revision: 2 };
		const screen = await openHistory(queued);
		await screen.getByRole('button', { name: /^Queued/ }).click();
		await expect.element(screen.getByText('Workflow revision 1 · Test this step')).toBeVisible();
		await expect.element(screen.getByText('Completed', { exact: true }).last()).toBeVisible();
		if (width === 1280)
			await expect.element(screen.getByRole('button', { name: /^Completed/ })).toBeVisible();
		const back = screen.getByRole('main').getByRole('button', { name: 'Runs', exact: true });
		await back.click();
		await expect.element(screen.getByRole('button', { name: /^Completed/ })).toBeVisible();
		await expect.element(screen.getByRole('button', { name: /^Queued/ })).not.toBeInTheDocument();
		await screen.getByRole('button', { name: /^Completed/ }).click();
		back.element().focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(screen.getByRole('button', { name: /^Completed/ })).toBeVisible();
		expect(post).not.toHaveBeenCalled();
	}
);

it('says why a reply was skipped and which steps the run left out', async () => {
	await page.viewport(320, 900);
	const reply = { id: 'reply', name: 'Say thanks', kind: 'reply' as const, inputs: {} };
	run = {
		...run,
		mode: 'live',
		definition: { ...initial.definition, steps: [reply, ...(initial.definition.steps ?? [])] },
		steps: [
			{
				step_id: reply.id,
				name: reply.name,
				kind: reply.kind,
				state: 'skipped',
				started_at: initial.created_at,
				inputs: { rendition_id: 'rendition-a', text: 'Thanks for reading' },
				output: {
					rendition_id: 'rendition-a',
					status: 'skipped',
					reason: "OpenPost can't reply from this TikTok account."
				}
			}
		]
	};
	const screen = await openHistory();
	await screen.getByRole('button', { name: /^Completed/ }).click();
	await expect
		.element(
			screen.getByText("OpenPost can't reply from this TikTok account.", { exact: true }).first()
		)
		.toBeVisible();
	await expect.element(screen.getByText('Not reached', { exact: true })).toBeVisible();
});

it('explains retained child states under a cancelled run', async () => {
	await page.viewport(320, 900);
	run = {
		...run,
		mode: 'live',
		state: 'cancelled',
		revision: 4,
		current_step_id: 'wait',
		source: { body: '{"ok":true}' },
		definition: {
			...initial.definition,
			steps: [
				...(initial.definition.steps ?? []),
				{
					id: 'wait',
					name: 'Wait',
					kind: 'wait',
					inputs: { minutes: { literal: 1 } }
				}
			]
		},
		steps: [
			{
				step_id: 'parse',
				kind: 'parse_json',
				name: 'Parse sample',
				state: 'succeeded',
				started_at: '2026-10-02T00:00:00Z',
				completed_at: '2026-10-02T00:00:01Z',
				inputs: { text: '{"ok":true}' },
				output: { value: { ok: true } }
			},
			{
				step_id: 'wait',
				kind: 'wait',
				name: 'Wait',
				state: 'waiting',
				started_at: '2026-10-02T00:00:01Z',
				inputs: { minutes: 1 },
				output: { until: '2026-10-02T00:01:00Z' }
			}
		]
	};
	const screen = await openHistory();
	await screen.getByRole('button', { name: /^Cancelled/ }).click();
	await expect
		.element(
			screen.getByText('This run was cancelled. Step states below show the last recorded state.', {
				exact: true
			})
		)
		.toBeVisible();
	const stepSummaries = () =>
		Array.from(document.querySelectorAll('summary'), (summary) =>
			summary.textContent?.replace(/\s+/g, ' ').trim()
		);
	await vi.waitFor(() =>
		expect(stepSummaries()).toEqual(
			expect.arrayContaining([
				// A finished step also says when it finished.
				expect.stringMatching(/^Parse sample Completed· \d{1,2}:\d{2}/),
				'Wait Waiting'
			])
		)
	);
	Array.from(document.querySelectorAll('summary'))
		.find((summary) => summary.textContent?.replace(/\s+/g, ' ').trim() === 'Wait Waiting')
		?.focus();
	await userEvent.keyboard('{Enter}');
	// The expanded step shows its recorded inputs in the shared data view.
	await expect.element(screen.getByText('minutes', { exact: true }).first()).toBeVisible();
	await expect
		.element(
			screen.getByRole('button', {
				name: 'Cancel remaining steps',
				exact: true
			})
		)
		.not.toBeInTheDocument();
	expect(post).not.toHaveBeenCalled();
});

it.each(['test', 'preview'] as const)(
	'marks historical %s output after a draft input edit without changing its result',
	async (mode) => {
		await page.viewport(1280, 900);
		const workflow: Workflow = {
			...initial,
			definition: {
				...initial.definition,
				steps: [
					{
						id: 'parse',
						name: 'Parse sample',
						kind: 'parse_json',
						inputs: { text: { literal: '{"value":1}' } }
					},
					{
						id: 'other',
						name: 'Other',
						kind: 'parse_json',
						inputs: { text: { literal: '{}' } }
					}
				]
			}
		};
		run = {
			...run,
			mode,
			definition:
				mode === 'test'
					? {
							schema: 1,
							source: { kind: 'manual' },
							steps: [workflow.definition.steps![0]]
						}
					: workflow.definition,
			steps: [
				{
					step_id: 'parse',
					kind: 'parse_json',
					name: 'Parse sample',
					state: 'succeeded',
					started_at: initial.created_at,
					inputs: { text: '{"value":1}' },
					output: { data: { value: 1 } }
				}
			]
		};
		// SAFETY: This save fixture returns the declared complete Workflow after the one independently authored literal change.
		vi.spyOn(client, 'PUT').mockResolvedValue({
			data: { ...workflow, revision: 2 },
			response: new Response()
		} as never);
		// SAFETY: This complete immutable Run is the declared response of the public execution fixture.
		post.mockResolvedValue({ data: run, response: new Response() } as never);
		const originalRun = structuredClone(run);
		const screen = await renderEditor(workflow);
		screen.container.style.height = '850px';
		await screen.getByRole('button', { name: /^Parse sample / }).click();
		if (mode === 'test') await testStep().click();
		else {
			await page.getByRole('button', { name: 'Back to canvas', exact: true }).click();
			await screen.getByRole('button', { name: 'Run preview', exact: true }).click();
			await screen.getByRole('tab', { name: 'Editor', exact: true }).click();
			await screen.getByRole('button', { name: /^Parse sample / }).click();
		}
		const output = page.getByRole('region', { name: 'Output', exact: true });
		await output.getByRole('tab', { name: 'JSON', exact: true }).click();
		expect(JSON.parse(output.element().querySelector('pre')!.textContent!)).toEqual({
			data: { value: 1 }
		});
		expect(
			page
				.getByText(
					'Configuration or test data changed since this result. Run again to check the current draft.',
					{ exact: true }
				)
				.query()
		).toBeNull();
		await page.getByRole('textbox', { name: 'Text', exact: true }).fill('{"value":2}');
		await expect
			.element(
				output.getByText(
					'Configuration or test data changed since this result. Run again to check the current draft.',
					{ exact: true }
				)
			)
			.toBeVisible();
		await expect.element(output.getByText('Completed', { exact: true })).toBeVisible();
		expect(JSON.parse(output.element().querySelector('pre')!.textContent!)).toEqual({
			data: { value: 1 }
		});
		expect(run).toEqual(originalRun);
	}
);

it.each([
	{ mode: 'live' as const, label: 'Live', width: 390 },
	{ mode: 'test' as const, label: 'Test this step', width: 320 }
])(
	'identifies $mode and its revision before opening run history',
	async ({ mode, label, width }) => {
		await page.viewport(width, 900);
		run = { ...run, mode, workflow_revision: 7 };
		const screen = await openHistory();
		const card = screen.getByRole('button', { name: /^Completed/ });
		await expect.element(card).toBeVisible();
		await expect.element(card.getByText(label, { exact: true })).toBeVisible();
		await expect.element(card.getByText('Workflow revision 7', { exact: true })).toBeVisible();
		card.element().focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(screen.getByText(`Workflow revision 7 · ${label}`)).toBeVisible();
		expect(post).not.toHaveBeenCalled();
	}
);

it('edits named routes on a phone while keeping the canvas left to right', async () => {
	await page.viewport(320, 800);
	const original = document.documentElement.dir;
	document.documentElement.dir = 'rtl';
	try {
		const screen = await renderEditor({
			...initial,
			definition: {
				schema: 1,
				source: { kind: 'manual' },
				steps: [
					{
						id: 'router',
						name: 'Sort comments',
						kind: 'ai_router',
						inputs: { text: { reference: 'source.body' } },
						routes: [
							{ id: 'a', label: 'Sales', description: 'Price' },
							{ id: 'b', label: 'Other', description: 'Other' }
						],
						fallback: 'skip'
					}
				]
			}
		});
		screen.container.style.height = '780px';
		expect(screen.container.querySelector('.workflow-canvas')?.getAttribute('dir')).toBe('ltr');
		await expect.element(screen.getByRole('button', { name: 'Add to Sales' })).toBeInTheDocument();
		await screen.getByText('Sort comments', { exact: true }).click();
		page.getByRole('button', { name: 'Add route', exact: true }).element().scrollIntoView();
		await page.screenshot({ path: '__screenshots__/router610-phone.png' });
		await page.getByRole('button', { name: 'Add route', exact: true }).click();
		const input = page.getByRole('textbox', { name: 'Route 3', exact: true });
		await input.fill('Help');
		await page.getByRole('button', { name: 'Move route 3 up' }).click();
		await expect
			.element(page.getByRole('textbox', { name: 'Route 2', exact: true }))
			.toHaveValue('Help');
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
		await page.viewport(390, 844);
		document.documentElement.classList.add('dark');
		await page.screenshot({ path: '__screenshots__/router610-dark.png' });
		document.documentElement.classList.remove('dark');
		await page.getByRole('button', { name: 'Remove route 2' }).click();
		await expect
			.element(page.getByRole('textbox', { name: 'Route 2', exact: true }))
			.toHaveValue('Other');
	} finally {
		document.documentElement.dir = original;
	}
});

it('explains skipped routes from the immutable history snapshot', async () => {
	await page.viewport(1280, 900);
	run = {
		...run,
		mode: 'live',
		definition: {
			schema: 1,
			source: { kind: 'manual' },
			steps: [
				{
					id: 'router',
					name: 'Sort comments',
					kind: 'ai_router',
					inputs: {},
					fallback: 'skip',
					routes: [
						{ id: 'help', label: 'Customer support', description: 'Questions' },
						{ id: 'other', label: 'Other', description: 'Other' }
					]
				}
			]
		},
		steps: [
			{
				step_id: 'router',
				kind: 'ai_router',
				name: 'Sort comments',
				state: 'succeeded',
				started_at: initial.created_at,
				inputs: {},
				output: {
					matched: false,
					route: 'help',
					probability: 0.54,
					margin: 0.08,
					status: 'skipped',
					uncertainty_reason: 'low_margin'
				}
			}
		]
	};
	const screen = await openHistory();
	await screen.getByRole('button', { name: /^Completed/ }).click();
	for (const text of ['Customer support', '54%', '8%', 'Too close to the next route', 'Skipped'])
		await expect.element(screen.getByText(text, { exact: true }).first()).toBeVisible();
});

const twoSteps: Workflow = {
	...initial,
	definition: {
		schema: 1,
		source: { kind: 'manual' },
		steps: [
			{
				id: 'parse',
				name: 'Parse sample',
				kind: 'parse_json',
				inputs: { text: { literal: '{"value":1}' } }
			},
			{ id: 'pause', name: 'Cool off', kind: 'wait', inputs: { minutes: { literal: 5 } } }
		]
	}
};
const stepButton = (id: string) =>
	document.querySelector<HTMLElement>(`.svelte-flow__node[data-id="${id}"] button`)!;
const workspaceFor = (name: string) => page.getByRole('dialog', { name, exact: true });
const postText = () => page.getByRole('textbox', { name: 'Text', exact: true });
const value = (reference: string) =>
	document.querySelector<HTMLElement>(`[data-variable="${reference}"]`)!;

it('opens a step over the canvas and gives the keyboard back to its node', async () => {
	await page.viewport(1280, 900);
	await openLayout(twoSteps);
	await userEvent.click(stepButton('pause'));
	const dialog = workspaceFor('Cool off');
	await expect.element(dialog.getByRole('region', { name: 'Input', exact: true })).toBeVisible();
	await expect.element(dialog.getByRole('region', { name: 'Output', exact: true })).toBeVisible();
	// Typing in a field is never a canvas shortcut.
	const name = page.getByRole('textbox', { name: 'Step name', exact: true });
	await name.fill('Rest');
	await userEvent.keyboard('{Backspace}{Delete}');
	await expect.element(name).toHaveValue('Res');
	await userEvent.keyboard('{Escape}');
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
	expect(document.activeElement).toBe(stepButton('pause'));
	await userEvent.keyboard('{Delete}');
	await expect.poll(() => stepButton('pause')).toBeNull();
	stepButton('parse').focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(workspaceFor('Parse sample')).toBeVisible();
});

it('keeps the original node when stepping away while a test waits for a save', async () => {
	await page.viewport(1280, 900);
	const pending = Promise.withResolvers<Workflow>();
	// SAFETY: The transport returns a Workflow on a successful draft save.
	const put = vi
		.spyOn(client, 'PUT')
		.mockImplementation(
			async () => ({ data: await pending.promise, response: new Response() }) as never
		);
	await openLayout(twoSteps);
	await userEvent.click(stepButton('parse'));
	await page.getByRole('textbox', { name: 'Step name', exact: true }).fill('Parse the data');
	await testStep().click();
	await expect.poll(() => put.mock.calls.length).toBe(1);
	await page.getByRole('button', { name: 'Next step: Cool off', exact: true }).click();
	await expect.element(workspaceFor('Cool off')).toBeVisible();
	pending.resolve({ ...twoSteps, revision: 2 });
	await expect.poll(() => post.mock.calls.length).toBe(1);
	expect(post.mock.lastCall).toMatchObject([
		'/workflows/{id}/test-node',
		{ body: { step_id: 'parse', expected_revision: 2 } }
	]);
});

it('keeps the step name and run controls within a narrow inspector at enlarged text', async () => {
	await page.viewport(320, 900);
	const root = document.documentElement;
	const { dir } = root;
	const size = root.style.fontSize;
	try {
		root.dir = 'rtl';
		root.style.fontSize = '200%';
		await openLayout(twoSteps);
		await userEvent.click(stepButton('parse'));
		const longName = 'ImportNorthwindIndustriesCustomerSupportMessages';
		const dialog = workspaceFor('Parse sample');
		await expect.element(dialog).toBeVisible();
		await dialog.getByRole('textbox', { name: 'Step name' }).fill(longName);
		const renamed = workspaceFor(longName);
		await expect.element(renamed).toBeVisible();
		const name = renamed.getByRole('textbox', { name: 'Step name' });
		const surface = renamed.element();
		await Promise.all(surface.getAnimations().map((animation) => animation.finished));
		expect(name.element().getBoundingClientRect().width).toBeGreaterThan(100);
		for (const section of ['header', 'footer']) {
			const bar = surface.querySelector(section)!;
			expect(bar.scrollWidth, section).toBeLessThanOrEqual(bar.clientWidth);
		}
	} finally {
		root.dir = dir;
		root.style.fontSize = size;
	}
});

it('moves between steps with the strip and Alt with the arrow keys', async () => {
	await page.viewport(1280, 900);
	await openLayout(twoSteps);
	stepButton('parse').focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(workspaceFor('Parse sample')).toBeVisible();
	await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
	await expect.element(workspaceFor('Cool off')).toBeVisible();
	await userEvent.keyboard('{Alt>}{ArrowLeft}{ArrowLeft}{/Alt}');
	await expect.element(workspaceFor('Run manually')).toBeVisible();
	await page.getByRole('button', { name: 'Next step: Parse sample', exact: true }).click();
	await expect.element(workspaceFor('Parse sample')).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.poll(() => document.activeElement).toBe(stepButton('parse'));
});

it('adds a value to the field used last, by press, by key and at the place it is dropped', async () => {
	await page.viewport(1280, 900);
	await openLayout({
		...initial,
		definition: {
			...initial.definition,
			steps: [
				{
					id: 'parse',
					name: 'Parse sample',
					kind: 'parse_json',
					inputs: { text: { literal: 'Read this' } }
				}
			]
		}
	});
	await userEvent.click(stepButton('parse'));
	await expect.element(postText()).toHaveTextContent('Read this');
	value('source.title').focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(postText()).toHaveTextContent('Read this Source: title');
	await expect.element(postText()).toHaveFocus();
	await userEvent.keyboard('!');
	await userEvent.click(value('source.url'));
	await expect.element(postText()).toHaveTextContent('Read this Source: title!Source: url');
	const transfer = new DataTransfer();
	const line = postText().element().querySelector('.cm-line')!.getBoundingClientRect();
	const at = { clientX: line.left + 1, clientY: line.top + line.height / 2 };
	const drag = (type: string, target: Element) =>
		target.dispatchEvent(
			new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, ...at })
		);
	drag('dragstart', value('source.body'));
	await expect.poll(() => document.querySelectorAll('[data-takes-variable]').length).toBe(1);
	drag('dragover', postText().element());
	drag('drop', postText().element());
	drag('dragend', value('source.body'));
	await expect
		.element(postText())
		.toHaveTextContent('Source: bodyRead this Source: title!Source: url');
	await expect.poll(() => document.querySelectorAll('[data-takes-variable]').length).toBe(0);
});

it('lets Escape close the variable suggestions before the workspace', async () => {
	await page.viewport(1280, 900);
	await openLayout(twoSteps);
	await userEvent.click(stepButton('parse'));
	await userEvent.click(postText());
	await userEvent.keyboard('{{{{ti');
	const suggestions = page.getByRole('listbox');
	await expect.element(suggestions).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.element(suggestions).not.toBeInTheDocument();
	// A closing dialog stays on screen for a moment, so its state is what counts.
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(workspaceFor('Parse sample').element().getAttribute('data-state')).toBe('open');
	await userEvent.keyboard('{Escape}');
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
});

it('keeps what each step gave and feeds it to the next one', async () => {
	await page.viewport(1280, 900);
	const workflow: Workflow = {
		...initial,
		definition: {
			...initial.definition,
			steps: [
				{
					id: 'parse',
					name: 'Parse sample',
					kind: 'parse_json',
					inputs: { text: { literal: '{"piece":"Bowl"}' } }
				},
				{
					id: 'shape',
					name: 'Shape it',
					kind: 'code',
					inputs: { data: { reference: 'parse.data' }, code: { literal: 'return input;' } }
				}
			]
		}
	};
	run = {
		...run,
		mode: 'test',
		steps: [
			{
				step_id: 'parse',
				kind: 'parse_json',
				name: 'Parse sample',
				state: 'succeeded',
				started_at: '2026-10-02T00:00:00.000Z',
				completed_at: '2026-10-02T00:00:00.240Z',
				inputs: {},
				output: { data: { piece: 'Bowl' } }
			}
		]
	};
	// SAFETY: This complete Run is the declared response of the node-test endpoint.
	post.mockResolvedValue({ data: run, response: new Response() } as never);
	await openLayout(workflow);
	await userEvent.click(stepButton('shape'));
	await expect.element(workspaceFor('Shape it')).toBeVisible();
	await userEvent.keyboard('{Control>}{Enter}{/Control}');
	// Its input is still unknown, so the test says which step comes first.
	expect(post).not.toHaveBeenCalled();
	await page.getByRole('button', { name: 'Open Parse sample', exact: true }).click();
	await expect.element(workspaceFor('Parse sample')).toBeVisible();
	await userEvent.keyboard('{Control>}{Enter}{/Control}');
	const output = page.getByRole('region', { name: 'Output', exact: true });
	await expect.element(output.getByText('Bowl', { exact: true })).toBeVisible();
	await expect.element(output.getByText(/240 ms/)).toBeVisible();
	await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
	const input = page.getByRole('region', { name: 'Input', exact: true });
	await expect.element(input.getByText('Bowl', { exact: true })).toBeVisible();
	run = {
		...run,
		id: 'second',
		steps: [
			{ ...run.steps![0], step_id: 'shape', kind: 'code', state: 'failed', error: 'no glaze' }
		]
	};
	// SAFETY: As above, for the second step's own test run.
	post.mockResolvedValue({ data: run, response: new Response() } as never);
	await testStep().click();
	await expect.element(output.getByRole('alert')).toHaveTextContent('No glaze.');
	expect(post.mock.lastCall).toMatchObject([
		'/workflows/{id}/test-node',
		{ body: { step_id: 'shape', data: { parse: { data: { piece: 'Bowl' } } } } }
	]);
	await userEvent.click(page.getByRole('button', { name: 'Previous step: Parse sample' }));
	await expect.element(output.getByText('Bowl', { exact: true })).toBeVisible();
});

it('opens a step with what it received and gave in the last run', async () => {
	await page.viewport(1280, 900);
	run = {
		...run,
		mode: 'live',
		source: { id: '7', title: 'Kiln news', body: '{"piece":"Vase"}', url: '', published_at: '' },
		steps: [
			{
				step_id: 'parse',
				kind: 'parse_json',
				name: 'Parse sample',
				state: 'succeeded',
				started_at: '2026-10-02T00:00:00.000Z',
				completed_at: '2026-10-02T00:00:00.240Z',
				inputs: {},
				output: { data: { piece: 'Vase' } }
			}
		]
	};
	// SAFETY: The summary list and the run detail both accept this complete Run fixture.
	vi.mocked(client.GET).mockImplementation(
		async (path) =>
			({
				data: path === '/workflow-run-summaries' ? [run] : run,
				response: new Response()
			}) as never
	);
	await openLayout();
	await userEvent.click(stepButton('parse'));
	await expect.element(workspaceFor('Parse sample')).toBeVisible();
	await expect
		.element(page.getByRole('region', { name: 'Input', exact: true }).getByText('Kiln news'))
		.toBeVisible();
	await expect
		.element(page.getByRole('region', { name: 'Output', exact: true }).getByText('Vase'))
		.toBeVisible();
});

it('remembers the pane widths, and shows one pane at a time on a phone', async () => {
	await page.viewport(1280, 900);
	const { screen } = await openLayout(twoSteps);
	await userEvent.click(stepButton('parse'));
	const handle = page.getByRole('separator', { name: 'Resize input', exact: true });
	const before = Number(handle.element().getAttribute('aria-valuenow'));
	handle.element().focus();
	await userEvent.keyboard('{ArrowRight}{ArrowRight}');
	const widened = Number(handle.element().getAttribute('aria-valuenow'));
	expect(widened).toBe(before + 32);
	await screen.unmount();
	await openLayout(twoSteps);
	await userEvent.click(stepButton('parse'));
	await expect.element(handle).toHaveAttribute('aria-valuenow', String(widened));
	await page.viewport(390, 780);
	await expect.element(postText()).toBeVisible();
	const input = page.getByRole('region', { name: 'Input', exact: true });
	await expect.element(input).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Input', exact: true }).click();
	await expect.element(input).toBeVisible();
	// A pressed value shows the setting it went into.
	await userEvent.click(value('source.title'));
	await expect.element(postText()).toHaveFocus();
	await expect.element(input).not.toBeInTheDocument();
});
