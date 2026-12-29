import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client, type Workspace } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import ScheduleSettingsTab from './ScheduleSettingsTab.svelte';
import '../../../routes/layout.css';

const studio = {
	id: 'studio',
	name: 'Studio',
	avatar_url: '',
	color: '#f97316',
	created_at: '2026-01-01T00:00:00Z',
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
} satisfies Workspace;
const shop = { ...studio, id: 'shop', name: 'Shop' } satisfies Workspace;

const settings = {
	name: 'Studio',
	avatar_url: '',
	color: '#f97316',
	timezone: 'UTC',
	week_start: 1,
	random_delay_minutes: 0,
	slot_start_hour: 8,
	slot_end_hour: 20,
	slot_interval_minutes: 15
};
const monday = {
	id: 'monday-nine',
	workspace_id: 'studio',
	local_day_of_week: 1,
	local_hour: 9,
	local_minute: 0,
	label: ''
};
const ok = () => ({ data: {}, response: new Response(null, { status: 200 }) });
const refused = () => ({
	error: { status: 500, detail: 'database unavailable' },
	response: new Response(null, { status: 500 })
});

let times: (typeof monday)[];
const patch = vi.fn();
const post = vi.fn();
const remove = vi.fn();

beforeEach(async () => {
	await page.viewport(900, 900);
	times = [monday];
	patch.mockImplementation(async () => ok());
	post.mockImplementation(async () => ok());
	remove.mockImplementation(async () => ok());
	const get = vi.fn().mockImplementation(async (path: string) => ({
		data: path === '/posting-schedules' ? times : settings,
		response: new Response()
	}));
	vi.spyOn(client, 'GET').mockImplementation(get);
	vi.spyOn(client, 'PATCH').mockImplementation(patch);
	vi.spyOn(client, 'POST').mockImplementation(post);
	vi.spyOn(client, 'DELETE').mockImplementation(remove);
	vi.spyOn(console, 'error').mockImplementation(() => {});
	await workspaceCtx.setWorkspace(studio);
});

afterEach(() => {
	cleanup();
	workspaceCtx.reset();
	queryClient.clear();
	vi.restoreAllMocks();
	patch.mockReset();
	post.mockReset();
	remove.mockReset();
});

function show() {
	return render(
		ScheduleSettingsTab,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

async function choose(field: string, option: string) {
	await page.getByRole('button', { name: field }).click();
	await page.getByRole('option', { name: option, exact: true }).click();
}

const requests = () =>
	patch.mock.calls.map(([, options]) => [options.params.path.id, options.body]);

it('keeps and saves a change made while an earlier one is saving', async () => {
	const first = Promise.withResolvers<ReturnType<typeof ok>>();
	patch.mockImplementationOnce(() => first.promise);
	show();
	await choose(m.settings_start_time(), '10:00 AM');
	await expect.poll(() => patch.mock.calls.length).toBe(1);

	await choose(m.settings_start_time(), '11:00 AM');
	first.resolve(ok());

	await expect.poll(() => patch.mock.calls.length).toBe(2);
	expect(requests()).toEqual([
		['studio', { slot_start_hour: 10 }],
		['studio', { slot_start_hour: 11 }]
	]);
	await expect.poll(() => workspaceCtx.settingsDirty).toBe(false);
	expect(workspaceCtx.settings.slot_start_hour).toBe(11);
});

it('saves the last change to its own workspace before a workspace switch', async () => {
	show();
	await choose(m.settings_time_variation(), '±15 minutes');
	await workspaceCtx.setWorkspace(shop);

	expect(requests()).toEqual([['studio', { random_delay_minutes: 15 }]]);
	expect(workspaceCtx.currentWorkspace?.id).toBe('shop');
	expect(workspaceCtx.settings.random_delay_minutes).toBe(0);
});

it('saves what is valid on leaving and drops hours the wrong way round', async () => {
	const view = show();
	await choose(m.settings_start_time(), '11:00 PM');
	await choose(m.settings_time_variation(), '±15 minutes');
	await view.unmount();

	await expect.poll(requests).toEqual([['studio', { random_delay_minutes: 15 }]]);
	await expect.poll(() => workspaceCtx.settingsDirty).toBe(false);
	expect(workspaceCtx.settings.slot_start_hour).toBe(8);
});

it('goes back to the saved value when a change is refused', async () => {
	patch.mockImplementationOnce(async () => refused());
	show();
	await choose(m.settings_time_variation(), '±15 minutes');
	await expect
		.element(page.getByRole('button', { name: m.settings_time_variation() }))
		.toHaveTextContent('±15 minutes');
	await expect
		.element(page.getByRole('button', { name: m.settings_time_variation() }))
		.toHaveTextContent(m.settings_no_delay());
	expect(workspaceCtx.settingsDirty).toBe(false);
});

it('lets an interval be typed in hours', async () => {
	show();
	const interval = page.getByRole('textbox', { name: m.settings_interval() });
	await interval.clear();
	await userEvent.type(interval, '1h30m');
	await expect.element(interval).toHaveValue('1h30m');
	await expect.poll(requests).toContainEqual(['studio', { slot_interval_minutes: 90 }]);
});

it('adds a posting time once and unticks the day again when it is refused', async () => {
	const add = Promise.withResolvers<ReturnType<typeof refused>>();
	post.mockImplementation(() => add.promise);
	show();
	const tuesday = page.getByRole('checkbox', {
		name: m.settings_toggle_schedule_cell({ day: 'Tuesday', time: '9:00 AM' })
	});
	await tuesday.click();
	await expect.element(tuesday).toBeChecked();
	await tuesday.click();
	expect(post).toHaveBeenCalledTimes(1);

	add.resolve(refused());
	await expect.element(tuesday).not.toBeChecked();
	expect(remove).not.toHaveBeenCalled();
});

it('shows the times that were added when a later day is refused', async () => {
	post
		.mockImplementationOnce(async () => {
			times = [...times, { ...monday, id: 'tuesday-nine', local_day_of_week: 2 }];
			return ok();
		})
		.mockImplementation(async () => refused());
	show();
	const tuesday = page.getByRole('checkbox', {
		name: m.settings_toggle_schedule_cell({ day: 'Tuesday', time: '9:00 AM' })
	});
	await expect.element(tuesday).not.toBeChecked();
	await page.getByRole('button', { name: m.settings_add_time(), exact: true }).click();
	await expect.element(tuesday).toBeChecked();
});

it('fits a 320px phone with large text, right to left', async () => {
	await page.viewport(320, 900);
	document.documentElement.style.fontSize = '24px';
	document.documentElement.dir = 'rtl';
	try {
		const { container } = show();
		container.style.padding = '16px';
		await page.getByRole('button', { name: m.settings_suggest_pattern() }).click();
		await expect
			.element(page.getByRole('button', { name: m.settings_suggested_posts_day() }))
			.toBeVisible();
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	} finally {
		document.documentElement.style.removeProperty('font-size');
		document.documentElement.removeAttribute('dir');
	}
});
