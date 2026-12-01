<script lang="ts">
	import { onMount } from 'svelte';
	import { dev } from '$app/env';
	import { m } from '#lib/paraglide/messages.js';
	import { canInstallApp, installApp, listenForAppInstallation } from '#lib/pwa/install.ts';
	import { dismissToast, showToast } from '#lib/toast.ts';
	import { captureClientException } from '@openpost/telemetry';

	const invitationKey = 'openpost:install-invitation-seen';

	async function install() {
		try {
			await installApp();
		} catch {
			showToast(m.pwa_install_failed(), 'error');
		}
	}

	onMount(() => {
		const stopListening = listenForAppInstallation();
		let invitation: string | number | undefined;
		const unsubscribe = canInstallApp.subscribe((available) => {
			if (!available) {
				if (invitation !== undefined) dismissToast(invitation);
				return;
			}
			if (!window.matchMedia('(min-width: 768px) and (pointer: fine)').matches) return;
			try {
				if (localStorage.getItem(invitationKey)) return;
				localStorage.setItem(invitationKey, '1');
			} catch {
				// Without durable dismissal storage, keep installation in the user menu.
				return;
			}
			invitation = showToast(m.pwa_install_title(), 'neutral', {
				id: 'pwa-install',
				description: m.pwa_install_description(),
				duration: 12_000,
				closeButton: true,
				actionLabel: m.pwa_install_action(),
				onAction: install
			});
		});
		if (!dev) {
			void import('virtual:pwa-register')
				.then(({ registerSW }) => {
					registerSW({
						immediate: true,
						onRegisteredSW: () => {
							// Workers before 2026-09 kept query-bearing pages in this cache. Current
							// workers never write it; if an older worker still in control recreates
							// it, a later app load deletes it again.
							void caches.delete('openpost-pages-1').catch(() => undefined);
						},
						onRegisterError: (error) => captureClientException(error, { operation: 'pwa_register' })
					});
				})
				.catch((error) => captureClientException(error, { operation: 'pwa_register' }));
		}
		return () => {
			unsubscribe();
			stopListening();
			if (invitation !== undefined) dismissToast(invitation);
		};
	});
</script>
