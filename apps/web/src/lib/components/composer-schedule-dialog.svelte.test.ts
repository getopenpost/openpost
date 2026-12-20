import { CalendarDate } from '@internationalized/date';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { queryClient } from '#lib/query/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import ComposerScheduleDialog from './composer-schedule-dialog.svelte';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

it('replaces a typed schedule when the next free slot arrives', async () => {
	vi.spyOn(schedulingQueryAPI, 'listPublications').mockResolvedValue([]);
	const screen = render(
		ComposerScheduleDialog,
		{
			open: true,
			workspaceId: 'schedule',
			timezone: 'America/New_York',
			weekStartsOn: 1,
			timeSlots: [],
			onSuggest: async () => {
				await screen.rerender({
					selectedDate: new CalendarDate(2099, 7, 21),
					selectedTime: '11:30'
				});
			},
			onSchedule: vi.fn()
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);

	const typed = page.getByLabelText('Schedule time', { exact: true });
	await typed.fill('2099-07-22T09:00');
	await page.getByRole('button', { name: 'Next free slot' }).click();
	await expect.element(page.getByLabelText('Publish time', { exact: true })).toHaveValue('11:30');
	await expect.element(typed).toHaveValue('');
});
