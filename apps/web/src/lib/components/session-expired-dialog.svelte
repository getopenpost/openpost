<script lang="ts">
	// Shown over the open page when the server rejects the session. Signing in
	// again here keeps every unsaved edit in memory; pending saves resume once
	// the same account is back. Leaving for the sign-in page returns here after.
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PasswordField from '#lib/components/password-field.svelte';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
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
			// The email is read-only; start where the person types.
			const field = document.querySelector<HTMLInputElement>(
				'[data-testid="session-expired-dialog"] input:not([readonly])'
			);
			if (!field) return;
			event.preventDefault();
			field.focus();
		}}
		class="sm:max-w-md"
		data-testid="session-expired-dialog"
	>
		<Dialog.Header>
			<Dialog.Title>{m.session_expired_title()}</Dialog.Title>
			<Dialog.Description>{m.session_expired_description()}</Dialog.Description>
		</Dialog.Header>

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
				<div class="space-y-2">
					<Label for="session-expired-email">{m.common_email()}</Label>
					<Input
						id="session-expired-email"
						type="email"
						value={email}
						readonly
						autocomplete="username"
					/>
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
					{busy ? m.auth_login_loading() : m.auth_login_submit()}
				</Button>
			</form>
		{/if}

		{#if hasPassword}
			<Button variant="ghost" class="w-full" disabled={busy} onclick={signInPage}>
				{m.session_expired_other_account()}
			</Button>
		{/if}
	</Dialog.Content>
</Dialog.Root>
