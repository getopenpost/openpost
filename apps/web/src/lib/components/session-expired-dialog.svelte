<script lang="ts">
	// Shown over the open page when the server rejects the session. Signing in
	// again here keeps every unsaved edit in memory; pending saves resume once
	// the same account is back. Leaving for the sign-in page returns here after.
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PasswordField from '#lib/components/password-field.svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { auth } from '#lib/stores/auth.ts';

	const email = $derived($auth.user?.email ?? '');
	const hasPassword = $derived($auth.user?.has_password !== false);
	let password = $state('');
	let code = $state('');
	let mfaToken = $state('');
	let mfaMethods = $state.raw<string[]>([]);
	let error = $state('');
	let busy = $state(false);
	const codeMethod = $derived(
		mfaMethods.includes('totp') ? 'totp' : mfaMethods.includes('recovery_code') ? 'recovery' : ''
	);

	function signInPage() {
		const here = `${page.url.pathname}${page.url.search}${page.url.hash}`;
		auth.endExpiredSession();
		void goto(resolveAppPath(`/login?redirect=${encodeURIComponent(here)}`));
	}

	/** The email never changes here; start where the person types. */
	function focusFirstField() {
		const field = document.querySelector<HTMLInputElement>(
			'[data-testid="session-expired-dialog"] input:not([readonly])'
		);
		field?.focus();
		return Boolean(field);
	}

	async function run(action: () => ReturnType<typeof auth.login>) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			const result = await action();
			if (result.success) return;
			if (result.requiresMfa && result.mfaToken) {
				mfaToken = result.mfaToken;
				mfaMethods = result.mfaMethods ?? [];
				await tick();
				focusFirstField();
				return;
			}
			// Email verification and other multi-step flows live on the sign-in page.
			if (result.requiresEmailVerification) {
				signInPage();
				return;
			}
			error = result.error || m.auth_login_failed();
		} finally {
			busy = false;
		}
	}

	function submitPassword(event: SubmitEvent) {
		event.preventDefault();
		void run(() => auth.login(email, password));
	}

	function submitCode(event: SubmitEvent) {
		event.preventDefault();
		const value = code.trim();
		void run(() =>
			codeMethod === 'totp'
				? auth.verifyTOTP(mfaToken, value)
				: auth.verifyRecoveryCode(mfaToken, value)
		);
	}
</script>

<Dialog.Root open>
	<Dialog.Content
		showCloseButton={false}
		escapeKeydownBehavior="ignore"
		interactOutsideBehavior="ignore"
		onOpenAutoFocus={(event) => {
			if (focusFirstField()) event.preventDefault();
		}}
		class="sm:max-w-md"
		data-testid="session-expired-dialog"
	>
		<Dialog.Header>
			<Dialog.Title>{m.session_expired_title()}</Dialog.Title>
			<Dialog.Description>
				{hasPassword ? m.session_expired_kept() : m.session_expired_leaving()}
			</Dialog.Description>
		</Dialog.Header>

		{#if hasPassword}
			<div
				class="flex flex-wrap items-center justify-between gap-x-4 rounded-md bg-muted ps-3 pe-1 max-sm:py-1"
			>
				<span class="min-w-0 truncate text-sm font-medium" dir="auto">{email}</span>
				<Button
					variant="ghost"
					size="sm"
					class="max-sm:-ms-2.5"
					disabled={busy}
					onclick={signInPage}
				>
					{m.session_expired_other_account()}
				</Button>
			</div>
		{/if}

		{#if error}<InlineNotice tone="error" message={error} />{/if}

		{#if !hasPassword}
			<Button class="w-full" onclick={signInPage}>{m.session_expired_sign_in_page()}</Button>
		{:else if mfaToken}
			{#if mfaMethods.includes('passkey')}
				<Button
					class="w-full gap-2"
					disabled={busy}
					onclick={() => void run(() => auth.verifyPasskey(mfaToken))}
				>
					{m.auth_login_passkey_submit()}
				</Button>
			{/if}
			{#if codeMethod}
				<form class="space-y-4" onsubmit={submitCode}>
					<div class="space-y-2">
						<Label for="session-expired-code">
							{codeMethod === 'totp'
								? m.auth_login_authenticator_code()
								: m.auth_login_recovery_code()}
						</Label>
						<Input
							id="session-expired-code"
							bind:value={code}
							autocomplete="one-time-code"
							inputmode={codeMethod === 'totp' ? 'numeric' : 'text'}
							maxlength={codeMethod === 'totp' ? 6 : 32}
							required
						/>
					</div>
					<Button
						type="submit"
						variant={mfaMethods.includes('passkey') ? 'outline' : 'default'}
						class="w-full gap-2"
						disabled={busy || code.trim().length < 6}
					>
						{#if busy}<ProtectedIcon
								icon="loading"
								class="size-4 animate-spin motion-reduce:animate-none"
							/>{/if}
						{m.auth_login_verify_code()}
					</Button>
				</form>
			{/if}
		{:else}
			<form class="space-y-4" onsubmit={submitPassword}>
				<!-- Password managers match the saved password by this field. -->
				<div class="sr-only" aria-hidden="true">
					<Input type="email" value={email} readonly tabindex={-1} autocomplete="username" />
				</div>
				<PasswordField
					id="session-expired-password"
					label={m.common_password()}
					bind:value={password}
					required
					autocomplete="current-password"
				/>
				<Button type="submit" class="w-full gap-2" disabled={busy || !password}>
					{#if busy}<ProtectedIcon
							icon="loading"
							class="size-4 animate-spin motion-reduce:animate-none"
						/>{/if}
					{busy ? m.auth_login_loading() : m.common_sign_in()}
				</Button>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
