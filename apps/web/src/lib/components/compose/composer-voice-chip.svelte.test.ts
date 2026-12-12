import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { page } from 'vitest/browser';
import { voiceProfileQueryKeys } from '@openpost/query-catalog';
import { queryClient } from '#lib/query/client.ts';
import ComposerVoiceChip from './composer-voice-chip.svelte';
import '../../../routes/layout.css';

it('shows assigned voices and allows the workspace default as a one-off override', async () => {
	const workspaceId = 'voices-test';
	const team = {
		id: 'team',
		name: 'Team',
		is_default: true,
		assigned_account_ids: []
	};
	const founder = {
		id: 'personal',
		name: 'Founder',
		is_default: false,
		assigned_account_ids: ['a']
	};
	queryClient.setQueryData(voiceProfileQueryKeys.list(workspaceId), [team, founder]);
	const onChange = vi.fn();
	const accounts = [{ id: 'a', label: '@me' }];
	const screen = await render(
		ComposerVoiceChip,
		{
			workspaceId,
			accounts,
			voiceProfileId: '',
			onChange
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	const chip = page.getByTestId('composer-voice-chip');
	await expect.element(chip).toHaveTextContent('Founder');
	await screen.rerender({
		accounts: [...accounts, { id: 'b', label: '@company' }]
	});
	await expect.element(chip).toHaveTextContent('Mixed voices');
	await chip.click();
	await page.getByRole('menuitemradio', { name: 'Team (default)' }).click();
	expect(onChange).toHaveBeenCalledWith('team');
	await screen.rerender({ voiceProfileId: 'team' });
	await expect.element(chip).toHaveTextContent('Team');
	await chip.click();
	await page.getByRole('menuitemradio', { name: /Use each account/ }).click();
	expect(onChange).toHaveBeenLastCalledWith('');
});
