import { cleanup, render } from 'vitest-browser-svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { Toaster } from '@openpost/ui/components/sonner';
import AppToast from './app-toast.svelte';

afterEach(cleanup);

it('does not report a dismissal when a new message replaces the old one', async () => {
	render(Toaster);
	const onDismiss = vi.fn();
	const notice = await render(AppToast, { message: 'Connecting account', onDismiss });
	await expect.element(page.getByText('Connecting account')).toBeVisible();

	await notice.rerender({ message: 'Still waiting', tone: 'warning', onDismiss });

	await expect.element(page.getByText('Connecting account')).not.toBeInTheDocument();
	await expect.element(page.getByText('Still waiting')).toBeVisible();
	expect(onDismiss).not.toHaveBeenCalled();
});

it('dismisses the message once and runs the action it offered', async () => {
	render(Toaster);
	const onDismiss = vi.fn();
	const onAction = vi.fn();
	await render(AppToast, { message: 'Save failed', actionLabel: 'Retry', onAction, onDismiss });

	await page.getByRole('button', { name: 'Retry' }).click();

	expect(onAction).toHaveBeenCalledOnce();
	expect(onDismiss).toHaveBeenCalledOnce();
});
