import { get } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import { canInstallApp, installApp, listenForAppInstallation } from './install.ts';

it('consumes an install prompt once and releases the browser listeners on teardown', async () => {
	const prompt = vi.fn(async () => {});
	const offer = () =>
		window.dispatchEvent(
			Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
				prompt,
				userChoice: Promise.resolve({ outcome: 'dismissed' })
			})
		);
	const stop = listenForAppInstallation();
	try {
		offer();
		expect(get(canInstallApp)).toBe(true);
		await Promise.all([installApp(), installApp()]);
		expect(prompt).toHaveBeenCalledOnce();
		expect(get(canInstallApp)).toBe(false);
		offer();
		window.dispatchEvent(new Event('appinstalled'));
		expect(get(canInstallApp)).toBe(false);
	} finally {
		stop();
	}
	expect(offer()).toBe(true);
	expect(get(canInstallApp)).toBe(false);
});
