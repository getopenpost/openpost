<script lang="ts">
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { tick, untrack } from 'svelte';
	import { page } from '$app/state';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import * as RadioGroup from '#lib/components/ui/radio-group/index.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import FeedbackMarkArea from '#lib/components/feedback-mark-area.svelte';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import {
		feedbackDiagnostics,
		type FeedbackDiagnosticsSnapshot
	} from '#lib/feedback-diagnostics.ts';
	import {
		captureViewport,
		closeUp,
		encodeShot,
		markShot,
		type FeedbackArea,
		type FeedbackShot
	} from '#lib/feedback-capture.ts';
	import { isFeedbackShortcut } from '#lib/shortcuts.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { feedbackConfigQueryOptions } from '@openpost/query-catalog';
	import { feedbackQueryAPI } from '#lib/query/feedback.ts';
	import { queryClient } from '#lib/query/client.ts';
	import Disclosure from '#lib/components/disclosure.svelte';

	type FeedbackCategory = 'bug' | 'idea' | 'question';
	// Send feedback first freezes the page as a picture, then lets the person
	// drag over the part they mean, and only then opens the form. Nothing
	// leaves the browser until they send it.
	type Step = 'idle' | 'capturing' | 'marking' | 'writing';

	const DEFAULT_MAX_SCREENSHOT_BYTES = 1_048_576;

	let step = $state<Step>('idle');
	let shot = $state.raw<FeedbackShot | null>(null);
	let area = $state.raw<FeedbackArea | null>(null);
	let remarking = false;
	let returnFocus: HTMLElement | null = null;
	let sending = $state(false);
	let error = $state('');
	let success = $state(false);
	let category = $state<FeedbackCategory>('bug');
	let message = $state('');
	let includeScreenshot = $state(false);
	let screenshotDataURL = $state('');
	let screenshotPreview = $state('');
	let screenshotBytes = $state(0);
	let screenshotError = $state('');
	let includeDiagnostics = $state(false);
	let diagnosticsPreview = $state<FeedbackDiagnosticsSnapshot | null>(null);
	let recentProblems = $state(0);
	const feedbackConfigQuery = createQuery(() => ({
		...feedbackConfigQueryOptions(feedbackQueryAPI),
		enabled: ui.isFeedbackOpen
	}));
	const config = $derived.by(() => {
		const data = feedbackConfigQuery.data;
		return data ? { ...data, diagnostic_categories: data.diagnostic_categories ?? [] } : null;
	});
	const loading = $derived(feedbackConfigQuery.isPending || feedbackConfigQuery.isFetching);
	const visibleError = $derived(error || (readQueryErrorMessage(feedbackConfigQuery.error) ?? ''));
	const dialogOpen = $derived(ui.isFeedbackOpen && step === 'writing');

	$effect(() => {
		const requested = ui.isFeedbackOpen;
		untrack(() => {
			if (requested && step === 'idle') void start();
			if (!requested && step !== 'idle') finish();
		});
	});

	async function start() {
		step = 'capturing';
		returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		if (success) resetForm();
		error = '';
		screenshotError = '';
		shot = null;
		area = null;
		remarking = false;
		clearScreenshot();
		recentProblems = feedbackDiagnostics.problemCount();
		// Two frames, so the menu or palette that started this is painted away
		// before the page is drawn.
		await tick();
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const [captured, loadedConfig] = await Promise.all([
			captureViewport(),
			queryClient.ensureQueryData(feedbackConfigQueryOptions(feedbackQueryAPI)).catch(() => null)
		]);
		if (!ui.isFeedbackOpen || step !== 'capturing') return;
		shot = captured;
		if (!captured) screenshotError = m.feedback_screenshot_failed();
		step = captured && loadedConfig?.enabled ? 'marking' : 'writing';
	}

	function finish() {
		step = 'idle';
		shot = null;
		area = null;
		clearScreenshot();
		const target = returnFocus;
		returnFocus = null;
		requestAnimationFrame(() => {
			if (target?.isConnected) target.focus();
		});
	}

	function onkeydown(event: KeyboardEvent) {
		if (!isFeedbackShortcut(event)) return;
		event.preventDefault();
		ui.openFeedback();
	}

	function handleOpenChange(isOpen: boolean) {
		if (!isOpen && step === 'writing') ui.closeFeedback();
	}

	function markAgain() {
		remarking = true;
		step = 'marking';
	}

	function finishMarking(next: FeedbackArea | null) {
		area = next;
		remarking = false;
		applyScreenshot();
		step = 'writing';
	}

	function cancelMarking() {
		if (remarking) {
			remarking = false;
			step = 'writing';
		} else {
			ui.closeFeedback();
		}
	}

	function applyScreenshot() {
		if (!shot) return;
		const marked = markShot(shot, area);
		const encoded = encodeShot(
			marked,
			config?.max_screenshot_bytes ?? DEFAULT_MAX_SCREENSHOT_BYTES
		);
		if (!encoded) {
			clearScreenshot();
			screenshotError = m.feedback_screenshot_failed();
			return;
		}
		screenshotError = '';
		screenshotDataURL = encoded.dataURL;
		screenshotPreview = closeUp(marked, shot, area);
		screenshotBytes = encoded.bytes;
		includeScreenshot = true;
	}

	function clearScreenshot() {
		includeScreenshot = false;
		screenshotDataURL = '';
		screenshotPreview = '';
		screenshotBytes = 0;
	}

	function diagnosticsSnapshot() {
		const snapshot = feedbackDiagnostics.snapshot(page.url.pathname, page.route.id ?? '');
		diagnosticsPreview = snapshot;
		return snapshot;
	}

	function resetForm() {
		success = false;
		error = '';
		category = 'bug';
		message = '';
		includeDiagnostics = false;
		diagnosticsPreview = null;
		clearScreenshot();
	}

	async function submit() {
		if (!message.trim()) {
			error = m.feedback_message_required();
			return;
		}
		sending = true;
		error = '';
		try {
			const encodedScreenshot = screenshotDataURL.split(',', 2)[1] ?? '';
			const body: components['schemas']['SubmitFeedbackInputBody'] = {
				category,
				message: message.trim()
			};
			if (includeScreenshot && encodedScreenshot) {
				body.screenshot = { mime_type: 'image/jpeg', data: encodedScreenshot };
			}
			if (includeDiagnostics) body.diagnostics = diagnosticsSnapshot();
			const { error: submitError } = await client.POST('/feedback', {
				body
			});
			if (submitError) {
				throw new Error(submitError.detail || m.feedback_send_failed());
			}
			success = true;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.feedback_send_failed();
		} finally {
			sending = false;
		}
	}
</script>

<svelte:window {onkeydown} />

{#if step === 'capturing'}
	<div
		data-feedback-ignore
		role="status"
		class="pointer-events-none fixed start-1/2 bottom-6 z-100 flex -translate-x-1/2 items-center rounded-full border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-lg rtl:translate-x-1/2"
	>
		<ProtectedIcon icon="loading" class="me-2 size-4 animate-spin motion-reduce:animate-none" />
		{m.feedback_screenshot_capturing()}
	</div>
{:else if step === 'marking' && shot}
	<FeedbackMarkArea {shot} onMark={finishMarking} onCancel={cancelMarking} />
{/if}

<Dialog.Root open={dialogOpen} onOpenChange={handleOpenChange}>
	<Dialog.Content
		class="max-h-[min(90dvh,48rem)] overflow-y-auto sm:max-w-xl"
		data-feedback-ignore
		overlayProps={{ 'data-feedback-ignore': '' }}
	>
		<Dialog.Header>
			<Dialog.Title>{m.feedback_open()}</Dialog.Title>
			<Dialog.Description>{m.feedback_description()}</Dialog.Description>
		</Dialog.Header>
		{#if config && feedbackConfigQuery.isError}
			<InlineNotice
				tone="warning"
				message={readQueryErrorMessage(feedbackConfigQuery.error) ?? m.feedback_load_failed()}
			>
				{#snippet actions()}
					<Button
						type="button"
						variant="outline"
						size="sm"
						onclick={() => void feedbackConfigQuery.refetch()}
					>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}

		{#if loading && !config}
			<div class="flex min-h-40 items-center justify-center text-sm text-muted-foreground">
				<ProtectedIcon icon="loading" class="me-2 size-4 animate-spin motion-reduce:animate-none" />
				{m.feedback_loading()}
			</div>
		{:else if !config}
			<InlineNotice tone="error" message={visibleError || m.feedback_load_failed()}>
				{#snippet actions()}
					<Button
						type="button"
						variant="outline"
						size="sm"
						onclick={() => void feedbackConfigQuery.refetch()}
					>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{:else if !config.enabled}
			<div class="space-y-4 py-2">
				<InlineNotice tone="info">
					<p class="font-medium">{m.feedback_disabled_title()}</p>
					<p class="mt-1 text-muted-foreground">{m.feedback_disabled_body()}</p>
				</InlineNotice>
				{#if config.support_url}
					<Button href={config.support_url} target="_blank" rel="noreferrer">
						{m.feedback_open_support()}
						<ThemeIcon role="external-link" class="ms-2 size-4" />
					</Button>
				{/if}
			</div>
		{:else if success}
			<div class="space-y-5 py-4 text-center">
				<ProtectedIcon icon="success" class="mx-auto size-10 text-emerald-600" />
				<div>
					<h3 class="font-medium">{m.feedback_success_title()}</h3>
					<p class="mt-1 text-sm text-muted-foreground">
						{m.feedback_success_body({ recipient: config.recipient || '' })}
					</p>
				</div>
				<div class="flex justify-center gap-2">
					<Button variant="outline" onclick={resetForm}>{m.feedback_send_another()}</Button>
					<Button onclick={() => ui.closeFeedback()}>{m.common_done()}</Button>
				</div>
			</div>
		{:else}
			<form
				class="space-y-5"
				onsubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<p class="rounded-md border bg-muted/35 px-3 py-2 text-sm font-medium">
					{m.feedback_recipient({ recipient: config.recipient || '' })}
				</p>

				<fieldset class="space-y-2">
					<legend class="text-sm font-medium">{m.media_type()}</legend>
					<RadioGroup.Root
						class="grid grid-cols-3 gap-2"
						value={category}
						onValueChange={(value) => (category = value as FeedbackCategory)}
						aria-label={m.media_type()}
					>
						{#each [['bug', m.feedback_category_bug()], ['idea', m.feedback_category_idea()], ['question', m.common_question()]] as option (option[0])}
							<label
								class={[
									'relative flex min-h-11 cursor-pointer items-center justify-center rounded-md border px-3 text-sm has-[[data-slot=radio-group-item]:focus-visible]:ring-2 has-[[data-slot=radio-group-item]:focus-visible]:ring-ring has-[[data-slot=radio-group-item]:focus-visible]:outline-none',
									category === option[0] && 'border-primary bg-primary/8 text-primary'
								]}
							>
								<!-- The radio item stays focusable for keyboard users but must not
									occupy flex layout: twMerge keeps the primitive's size/position
									classes alongside sr-only, which pushed the label text off-center. -->
								<RadioGroup.Item
									class="peer absolute m-0 size-0 border-0 p-0 opacity-0"
									value={option[0]}
									aria-label={option[1]}
								/>{option[1]}
							</label>
						{/each}
					</RadioGroup.Root>
				</fieldset>

				<label class="block space-y-2">
					<span class="text-sm font-medium">{m.feedback_message()}</span>
					<Textarea
						class="min-h-28"
						bind:value={message}
						maxlength={config.max_message_characters}
						placeholder={m.feedback_message_placeholder()}
						required
					/>
				</label>

				{#if includeScreenshot && screenshotDataURL}
					<div class="space-y-2">
						<div class="overflow-hidden rounded-md border bg-muted">
							<img
								src={screenshotPreview || screenshotDataURL}
								alt={m.feedback_screenshot()}
								class="max-h-52 w-full object-contain"
							/>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							<Button type="button" variant="outline" size="sm" onclick={markAgain}>
								{m.feedback_mark_again()}
							</Button>
							<Button type="button" variant="ghost" size="sm" onclick={clearScreenshot}>
								{m.feedback_screenshot_remove()}
							</Button>
							<span class="ms-auto text-xs text-muted-foreground">
								{Math.ceil(screenshotBytes / 1024)} KB
							</span>
						</div>
						<p class="text-xs leading-5 text-muted-foreground">
							{m.feedback_screenshot_privacy()}
						</p>
					</div>
				{:else if shot}
					<Button type="button" variant="outline" size="sm" onclick={applyScreenshot}>
						{m.feedback_screenshot()}
					</Button>
				{/if}
				{#if screenshotError}
					<p class="text-xs text-destructive">{screenshotError}</p>
				{/if}

				<div class="space-y-3 rounded-md border p-3">
					<label class="flex cursor-pointer items-start gap-3">
						<Checkbox
							class="mt-0.5"
							bind:checked={includeDiagnostics}
							onCheckedChange={() => {
								diagnosticsPreview = includeDiagnostics ? diagnosticsSnapshot() : null;
							}}
						/>
						<span>
							<span class="block text-sm font-medium">{m.feedback_diagnostics()}</span>
							<span class="mt-1 block text-xs leading-5 text-muted-foreground">
								{m.feedback_diagnostics_help()}
							</span>
						</span>
					</label>
					{#if recentProblems > 0}
						<p class="text-xs font-medium">
							{m.feedback_diagnostics_recent({ count: recentProblems })}
						</p>
					{/if}
					<ul class="list-disc space-y-1 ps-5 text-xs text-muted-foreground">
						{#each config.diagnostic_categories as diagnostic (diagnostic)}
							<li>{diagnostic}</li>
						{/each}
					</ul>
					{#if includeDiagnostics && diagnosticsPreview}
						<Disclosure
							summary={m.feedback_diagnostics_preview()}
							class="rounded-md bg-muted/45 p-2 text-xs"
						>
							<pre
								class="mt-2 max-h-40 overflow-auto break-all whitespace-pre-wrap">{JSON.stringify(
									diagnosticsPreview,
									null,
									2
								)}</pre>
						</Disclosure>
					{/if}
				</div>

				{#if error}<InlineNotice tone="error" message={error} />{/if}

				<Dialog.Footer>
					<Button type="button" variant="outline" onclick={() => ui.closeFeedback()}>
						{m.common_cancel()}
					</Button>
					<Button type="submit" disabled={sending || !message.trim()}>
						{#if sending}<ProtectedIcon
								icon="loading"
								class="me-2 size-4 animate-spin motion-reduce:animate-none"
							/>{/if}
						{sending ? m.feedback_sending() : m.feedback_send()}
					</Button>
				</Dialog.Footer>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
