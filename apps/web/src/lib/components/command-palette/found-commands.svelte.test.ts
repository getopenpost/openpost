import type { Finding, FindingGroup, Findings } from '@openpost/query-catalog';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import CommandPalette from './command-palette.svelte';
import { commandPalette } from './palette-store.svelte';
import '../../../routes/layout.css';

const { goto, answers } = vi.hoisted(() => ({
	goto: vi.fn(async () => {}),
	answers: new Map<string, (findings: Findings) => void>()
}));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({
	goto,
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn(),
	replaceState: vi.fn()
}));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('#lib/query/search.ts', () => ({
	searchQueryAPI: {
		search: (_workspace: string, { text }: { text: string }) =>
			new Promise<Findings>((resolve) => answers.set(text, resolve))
	}
}));

const finding = (kind: Finding['kind'], id: string, title: string): Finding => ({
	kind,
	id,
	title,
	place: 'text',
	excerpt: [{ text: title, match: true }],
	occurred_at: '2026-12-01T09:00:00Z'
});
const group = (kind: Finding['kind'], ...titles: string[]): FindingGroup => ({
	kind,
	total: titles.length,
	more: false,
	results: titles.map((title) => finding(kind, title, title))
});
/** Lets one request answer, once the palette has sent it. */
async function answer(text: string, ...groups: FindingGroup[]) {
	await expect.poll(() => answers.has(text)).toBe(true);
	const findings: Findings = { close: false, groups };
	answers.get(text)?.(findings);
}
const option = (name: string) => page.getByRole('option', { name });
const rowIds = () =>
	page
		.getByTestId('command-palette-item')
		.elements()
		.map((row) => row.getAttribute('data-command-id'));

beforeEach(async () => {
	answers.clear();
	goto.mockClear();
	// SAFETY: the palette reads only the fields set here.
	workspaceCtx.currentWorkspace = {
		id: 'ws-1',
		name: 'Studio',
		role: 'admin',
		can_edit: true
	} as NonNullable<typeof workspaceCtx.currentWorkspace>;
	await render(
		CommandPalette,
		{ shellDialogs: false, isInstanceAdmin: false, showHostedBilling: false },
		{
			wrapper: QueryClientProvider,
			wrapperProps: { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }
		}
	);
	commandPalette.open();
	return () => {
		commandPalette.close();
		workspaceCtx.currentWorkspace = null;
	};
});

it('keeps the chosen row in place when a later answer brings new rows', async () => {
	const input = page.getByTestId('command-palette-input');
	await input.fill('glazq');
	await answer('glazq', group('post', 'glazqx one', 'glazqx two'));
	await expect.element(option('glazqx one')).toHaveAttribute('aria-selected', 'true');

	await input.fill('glazqx');
	await expect.element(option('glazqx two')).toBeVisible();
	await userEvent.keyboard('{ArrowDown}');
	await expect.element(option('glazqx two')).toHaveAttribute('aria-selected', 'true');
	const top = option('glazqx two').element().getBoundingClientRect().top;

	await answer('glazqx', group('media', 'glazqx picture'), group('post', 'glazqx new'));
	await expect.element(option('glazqx picture')).toBeVisible();
	await expect.element(option('glazqx two')).toHaveAttribute('aria-selected', 'true');
	expect(option('glazqx two').element().getBoundingClientRect().top).toBe(top);
	expect(rowIds().slice(0, 2)).toEqual(['found:post:glazqx one', 'found:post:glazqx two']);
});

it('ignores an answer to words that are no longer typed', async () => {
	const input = page.getByTestId('command-palette-input');
	await input.fill('glazq');
	await expect.poll(() => answers.has('glazq')).toBe(true);
	await input.fill('kilnq');
	await answer('kilnq', group('note', 'kilnq note'));
	await expect.element(option('kilnq note')).toBeVisible();
	await answer('glazq', group('post', 'glazq late'));
	await new Promise((resolve) => setTimeout(resolve, 100));
	await expect.element(option('glazq late')).not.toBeInTheDocument();
	expect(rowIds()).toEqual(['found:note:kilnq note', 'found:all']);
});

it('opens the full search with Enter before an answer arrives', async () => {
	await page.getByTestId('command-palette-input').fill('glazq cup');
	await userEvent.keyboard('{Enter}');
	expect(goto).toHaveBeenCalledExactlyOnceWith('/search?q=glazq%20cup');
	expect(commandPalette.isOpen).toBe(false);
});

it('puts a command first when its words are typed', async () => {
	await page.getByTestId('command-palette-input').fill('settings');
	await answer('settings', group('post', 'settings for the kiln'));
	await expect.element(option('settings for the kiln')).toBeVisible();
	expect(rowIds()[0]).not.toContain('found:');
	expect(page.getByTestId('command-palette-item').elements()[0].getAttribute('aria-selected')).toBe(
		'true'
	);
});
