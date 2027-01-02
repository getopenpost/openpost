<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onMount } from 'svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolve } from '$app/paths';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PasswordField from '#lib/components/password-field.svelte';
	import {
		PASSWORD_MIN_CHARACTERS,
		PASSWORD_MAX_CHARACTERS,
		passwordCharacterCount
	} from '#lib/password-policy.ts';
	import FieldFeedback from '#lib/components/field-feedback.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { client } from '#lib/api/client.ts';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { endedAccessLines } from '#lib/auth/ended-access.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';

	let token = $state('');
	let checkedToken = $state(false);
	let newPassword = $state('');
	let confirmPassword = $state('');
	let error = $state('');
	let loading = $state(false);
	let complete = $state(false);
	let outcome = $state.raw<string[]>([]);
	let newPasswordTouched = $state(false);
	let confirmPasswordTouched = $state(false);
	let formEl = $state<HTMLFormElement | null>(null);
	const passwordLength = $derived(passwordCharacterCount(newPassword));
	const passwordHasMinimum = $derived(passwordLength >= PASSWORD_MIN_CHARACTERS);
	const passwordsMatch = $derived(confirmPassword.length > 0 && confirmPassword === newPassword);
	const newPasswordError = $derived(validatePassword(newPassword));
	const confirmPasswordError = $derived(
		!confirmPassword
			? m.common_this_field_is_required()
			: newPassword !== confirmPassword
				? m.auth_register_password_mismatch()
				: ''
	);
	function validatePassword(value: string): string {
		const count = passwordCharacterCount(value);
		if (!count) return m.common_this_field_is_required();
		if (count < PASSWORD_MIN_CHARACTERS) return m.auth_register_password_short();
		if (count > PASSWORD_MAX_CHARACTERS) return m.auth_register_password_long();
		return '';
	}

	onMount(() => {
		const fragment = new URLSearchParams(window.location.hash.slice(1));
		token = fragment.get('token')?.trim() ?? '';
		history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}`);
		checkedToken = true;
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (loading) return;
		error = '';
		newPasswordTouched = true;
		confirmPasswordTouched = true;
		if (!token) {
			error = m.auth_reset_invalid_link();
			return;
		}
		if (newPasswordError) {
			formEl?.querySelector<HTMLInputElement>('#new-password')?.focus();
			return;
		}
		if (confirmPasswordError) {
			formEl?.querySelector<HTMLInputElement>('#confirm-password')?.focus();
			return;
		}

		loading = true;
		try {
			const result = await client.POST('/auth/password-reset/confirm', {
				body: { token, new_password: newPassword }
			});
			if (result.error) {
				// A link cut short by an email client can never work, so stop asking for a password.
				if (result.response.status === 422) token = '';
				else error = toUserMessage(apiProblem(result), m.auth_reset_failed());
				return;
			}
			const { ended, linked_sign_ins: linked } = result.data;
			outcome = endedAccessLines(ended);
			if (linked?.length) {
				const names = new Intl.ListFormat(getLocaleTag(), { type: 'disjunction' }).format(linked);
				outcome.push(m.auth_reset_linked({ names }));
			}
			token = '';
			newPassword = '';
			confirmPassword = '';
			complete = true;
		} catch {
			error = m.error_reason_network();
		} finally {
			loading = false;
		}
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.auth_reset_title())}</title>
</svelte:head>

{#if !checkedToken}
	<StandaloneShell
		title={m.auth_reset_heading()}
		description={m.auth_reset_ends()}
		logoHref="/"
		loading
		loadingLabel={m.common_loading()}
	/>
{:else if complete}
	{#snippet successIcon()}
		<ProtectedIcon icon="success" class="size-6 text-success-foreground" />
	{/snippet}
	<StandaloneShell
		title={m.auth_reset_success_title()}
		description={m.auth_reset_signed_out()}
		icon={successIcon}
		logoHref="/"
	>
		{#if outcome.length}
			<ul class="mb-4 space-y-1 text-center text-sm wrap-anywhere text-muted-foreground">
				{#each outcome as line (line)}<li>{line}</li>{/each}
			</ul>
		{/if}
		<Button variant="focal" href={resolve('login')} multiline class="w-full">
			{m.auth_reset_sign_in()}
		</Button>
	</StandaloneShell>
{:else if !token}
	<StandaloneShell title={m.auth_reset_heading()} logoHref="/">
		<InlineNotice tone="error" message={m.auth_reset_invalid_link()} />
		<Button variant="focal" href={resolve('forgot-password')} multiline class="mt-4 w-full">
			{m.auth_reset_request_new()}
		</Button>
		<Button variant="link" href={resolve('login')} multiline class="mt-2 w-full">
			{m.auth_verify_email_back_to_login()}
		</Button>
	</StandaloneShell>
{:else}
	<StandaloneShell title={m.auth_reset_heading()} description={m.auth_reset_ends()} logoHref="/">
		{#if error}
			<InlineNotice tone="error" message={error} class="mb-4" />
		{/if}

		<form bind:this={formEl} novalidate onsubmit={submit} class="space-y-4" aria-busy={loading}>
			<div
				class="space-y-1.5"
				onfocusout={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
						newPasswordTouched = true;
					}
				}}
			>
				<PasswordField
					id="new-password"
					label={m.settings_new_password()}
					bind:value={newPassword}
					invalid={newPasswordTouched && Boolean(newPasswordError)}
					minlength={PASSWORD_MIN_CHARACTERS}
					autocomplete="new-password"
					describedby="new-password-feedback password-length"
					disabled={loading}
					required
				/>
				<FieldFeedback
					id="new-password-feedback"
					error={newPasswordError}
					touched={newPasswordTouched}
				/>
				<div id="password-length" aria-live="polite">
					{#if !newPasswordTouched || !newPasswordError}
						<p class="flex items-center gap-1.5 text-xs text-muted-foreground">
							{#if passwordHasMinimum && !newPasswordError}
								<ThemeIcon role="check" class="size-4 shrink-0 text-success-foreground" />
								<span class="sr-only">{m.auth_password_rule_met()}</span>
							{/if}
							{m.auth_password_rule_minimum()}
						</p>
					{/if}
				</div>
			</div>
			<div
				class="space-y-1.5"
				onfocusout={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
						confirmPasswordTouched = true;
					}
				}}
			>
				<PasswordField
					id="confirm-password"
					label={m.settings_confirm_new_password()}
					bind:value={confirmPassword}
					invalid={confirmPasswordTouched && Boolean(confirmPasswordError)}
					minlength={PASSWORD_MIN_CHARACTERS}
					autocomplete="new-password"
					describedby="confirm-password-feedback password-match"
					disabled={loading}
					required
				/>
				<FieldFeedback
					id="confirm-password-feedback"
					error={confirmPasswordError}
					touched={confirmPasswordTouched}
				/>
				<div id="password-match" aria-live="polite">
					{#if passwordsMatch}
						<p class="flex items-center gap-1.5 text-xs text-muted-foreground">
							<ThemeIcon role="check" class="size-4 shrink-0 text-success-foreground" />
							{m.auth_password_rule_match()}
						</p>
					{/if}
				</div>
			</div>
			<Button type="submit" variant="focal" multiline class="w-full gap-2" disabled={loading}>
				{#if loading}
					<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{/if}
				{loading ? m.auth_reset_loading() : m.auth_reset_submit()}
			</Button>
		</form>

		{#if error}
			<Button variant="outline" href={resolve('forgot-password')} multiline class="mt-3 w-full">
				{m.auth_reset_request_new()}
			</Button>
		{/if}
		<Button variant="ghost" href={resolve('login')} multiline class="mt-2 w-full">
			{m.auth_verify_email_back_to_login()}
		</Button>
	</StandaloneShell>
{/if}
