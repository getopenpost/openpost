import { CalendarDate } from '@internationalized/date';
import { QueryClientProvider } from '@tanstack/svelte-query';
import type { ComponentProps } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { queryClient } from '#lib/query/client.ts';
import { analyticsQueryAPI } from '#lib/query/analytics.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import ComposerScheduleDialog from './composer-schedule-dialog.svelte';

type Props = ComponentProps<typeof ComposerScheduleDialog>;

const july21 = new CalendarDate(2099, 7, 21);
// SAFETY: the dialog reads only the fields set here.
const scheduled = (id: string, scheduled_at: string, title: string) =>
	({ id, workspace_id: 'schedule', status: 'scheduled', scheduled_at, title }) as never;

// SAFETY: the dialog reads only posting times from the results.
const results = (times: { weekday: number; hour: number; posts: number; of_usual: number }[]) =>
	({ posting_times: { times } }) as never;

beforeEach(() => {
	vi.spyOn(analyticsQueryAPI, 'getAnalyticsOverview').mockResolvedValue(results([]));
	vi.spyOn(schedulingQueryAPI, 'listPublications').mockResolvedValue([]);
	vi.spyOn(schedulingQueryAPI, 'listFreePostingTimes').mockResolvedValue([]);
	vi.spyOn(schedulingQueryAPI, 'getNextPostingSlot').mockResolvedValue({
		slot_time: '2099-07-21T11:30:00-04:00',
		message: ''
	});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

function open(props: Partial<Props> = {}) {
	const bound = $state<{ selectedDate?: CalendarDate; selectedTime: string | null }>({
		selectedDate: props.selectedDate,
		selectedTime: props.selectedTime ?? null
	});
	const onSchedule = vi.fn(props.onSchedule ?? (() => {}));
	const onPlan = vi.fn(props.onPlan ?? (() => {}));
	render(
		ComposerScheduleDialog,
		{
			open: true,
			workspaceId: 'schedule',
			timezone: 'America/New_York',
			weekStartsOn: 1,
			pickerTimes: () => [],
			...props,
			onSchedule,
			onPlan,
			get selectedDate() {
				return bound.selectedDate;
			},
			set selectedDate(value) {
				bound.selectedDate = value;
			},
			get selectedTime() {
				return bound.selectedTime;
			},
			set selectedTime(value) {
				bound.selectedTime = value;
			}
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	const saved = () => `${bound.selectedDate?.toString()} ${bound.selectedTime}`;
	return { onSchedule, onPlan, saved };
}

const typed = page.getByLabelText('Schedule time', { exact: true });
const time = page.getByLabelText('Publish time', { exact: true });
const readback = page.getByTestId('schedule-readback');

it('resolves typed text live and schedules it with Enter', async () => {
	const { onSchedule, saved } = open();
	await typed.fill('21 july 2099 14:30');
	await expect.element(readback).toHaveTextContent('Tuesday, July 21, 2099, 2:30 PM');
	await expect.element(page.getByRole('button', { name: /2:30 PM This post/ })).toBeVisible();
	await userEvent.keyboard('{Enter}');
	expect(onSchedule).toHaveBeenCalledOnce();
	expect(saved()).toBe('2099-07-21 14:30');
});

it('schedules nothing while the text cannot be read', async () => {
	const { onSchedule } = open({ selectedDate: july21, selectedTime: '09:00' });
	await typed.fill('someday');
	await userEvent.keyboard('{Enter}');
	await expect.element(readback).toHaveTextContent('Enter a time like');
	expect(onSchedule).not.toHaveBeenCalled();
});

it('replaces typed text with the next free slot', async () => {
	open();
	await typed.fill('2099-07-22T09:00');
	await page.getByRole('button', { name: 'Next free slot' }).click();
	await expect.element(time).toHaveValue('11:30');
	await expect.element(typed).toHaveValue('');
});

it('places the post among the planned posts and free slots of the day', async () => {
	vi.mocked(schedulingQueryAPI.listPublications).mockResolvedValue([
		scheduled('taken', '2099-07-21T16:00:00Z', 'Kiln news'),
		scheduled('self', '2099-07-21T22:00:00Z', 'The post being moved')
	]);
	vi.mocked(schedulingQueryAPI.listFreePostingTimes).mockResolvedValue([
		{ at: '2099-07-21T12:00:00Z', date: '2099-07-21', time: '08:00' },
		{ at: '2099-07-21T22:00:00Z', date: '2099-07-21', time: '18:00' },
		{ at: '2099-07-22T12:00:00Z', date: '2099-07-22', time: '08:00' }
	]);
	const { saved } = open({ selectedDate: july21, selectedTime: '09:00', publicationId: 'self' });
	const agenda = page.getByTestId('schedule-dialog-agenda');
	await expect.element(agenda.getByText('Kiln news')).toBeVisible();
	const rows = agenda.getByRole('listitem');
	await expect
		.poll(() => rows.elements().map((row) => row.textContent.replace(/\s+/g, ' ').trim()))
		.toEqual(['8:00 AM Free slot', '9:00 AM This post', '12:00 PM Kiln news', '6:00 PM Free slot']);
	await agenda.getByRole('button', { name: /6:00 PM/ }).click();
	expect(saved()).toBe('2099-07-21 09:00');
	await page.getByRole('button', { name: 'Schedule', exact: true }).click();
	expect(saved()).toBe('2099-07-21 18:00');
});

it('marks the free slots and hours of the day whose posts did well before', async () => {
	const tuesday = { weekday: 2, posts: 3 };
	vi.mocked(analyticsQueryAPI.getAnalyticsOverview).mockResolvedValue(
		results([
			{ ...tuesday, hour: 12, of_usual: 2.4 },
			{ ...tuesday, hour: 18, of_usual: 1.8 },
			{ ...tuesday, hour: 20, of_usual: 1.5 },
			{ ...tuesday, hour: 21, of_usual: 1.1 },
			{ weekday: 2, posts: 1, hour: 8, of_usual: 5 },
			{ weekday: 3, posts: 3, hour: 9, of_usual: 3 }
		])
	);
	vi.mocked(schedulingQueryAPI.listPublications).mockResolvedValue([
		scheduled('taken', '2099-07-21T16:00:00Z', 'Kiln news')
	]);
	vi.mocked(schedulingQueryAPI.listFreePostingTimes).mockResolvedValue([
		{ at: '2099-07-21T12:00:00Z', date: '2099-07-21', time: '08:00' },
		{ at: '2099-07-21T22:00:00Z', date: '2099-07-21', time: '18:00' }
	]);
	open({ selectedDate: july21 });
	const rows = page.getByTestId('schedule-dialog-agenda').getByRole('listitem');
	await expect
		.poll(() => rows.elements().map((row) => row.textContent.replace(/\s+/g, ' ').trim()))
		.toEqual([
			'8:00 AM Free slot',
			'12:00 PM Kiln news',
			'6:00 PM Did well before',
			'8:00 PM Did well before'
		]);
});

it('saves a planned date and offers a connection when the post cannot be scheduled', async () => {
	const onConnect = vi.fn(() => {});
	const { onSchedule, onPlan } = open({ mode: 'plan', note: 'Still a draft.', onConnect });
	await expect.element(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
	await typed.fill('2099-07-22T09:00');
	await page.getByRole('button', { name: 'Save planned date' }).click();
	expect(onPlan).toHaveBeenCalledOnce();
	expect(onSchedule).not.toHaveBeenCalled();
});

it('stays open with the reason until the post is scheduled, and puts the old time back', async () => {
	const answer = Promise.withResolvers<string>();
	const answers = [answer.promise, Promise.resolve('')];
	const { saved } = open({
		selectedDate: july21,
		selectedTime: '09:00',
		onSchedule: () => answers.shift()
	});
	await typed.fill('2099-07-22T10:00');
	const confirm = page.getByRole('button', { name: 'Schedule', exact: true });
	await confirm.click();
	await expect.element(confirm).toBeDisabled();
	answer.resolve('OpenPost could not reach the server.');
	await expect.element(readback).toHaveTextContent('OpenPost could not reach the server.');
	await expect.element(page.getByRole('dialog')).toBeVisible();
	expect(saved()).toBe('2099-07-21 09:00');
	await confirm.click();
	await expect.poll(() => page.getByRole('dialog').elements()).toHaveLength(0);
	expect(saved()).toBe('2099-07-22 10:00');
});

it('leads to the problem with the chosen time kept', async () => {
	const onFix = vi.fn(() => {});
	const { saved } = open({ mode: 'plan', note: 'Instagram needs a picture.', onFix });
	await typed.fill('2099-07-22T09:00');
	await page.getByRole('button', { name: 'Show me', exact: true }).click();
	await expect.poll(() => onFix.mock.calls.length).toBe(1);
	expect(saved()).toBe('2099-07-22 09:00');
	await expect.element(page.getByTestId('schedule-dialog-shell')).not.toBeInTheDocument();
});

it.each([
	[false, 'Clear date'],
	[true, 'Clear schedule']
])('names what clearing takes away when scheduled is %s', async (scheduled, label) => {
	open({ scheduled, selectedDate: july21, selectedTime: '09:00', onClear: () => {} });
	await expect.element(page.getByRole('button', { name: /^Clear/ })).toHaveTextContent(label);
});

it.each(['close', 'edit'])('abandons a pending next-slot submission on %s', async (action) => {
	const slot = Promise.withResolvers<{ slot_time: string; message: string }>();
	vi.mocked(schedulingQueryAPI.getNextPostingSlot).mockReturnValue(slot.promise);
	const { onSchedule, saved } = open({ selectedDate: july21, selectedTime: '09:00' });
	await typed.fill('next free slot');
	await userEvent.keyboard('{Enter}');
	await expect.element(page.getByRole('button', { name: 'Next free slot' })).toBeDisabled();
	if (action === 'close') await userEvent.keyboard('{Escape}');
	else await typed.fill('2099-07-22T09:00');
	slot.resolve({ slot_time: '2099-07-21T11:30:00-04:00', message: '' });
	await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
	await new Promise((resolve) => requestAnimationFrame(resolve));
	expect(onSchedule).not.toHaveBeenCalled();
	expect(saved()).toBe('2099-07-21 09:00');
	if (action === 'edit') await expect.element(typed).toHaveValue('2099-07-22T09:00');
});
