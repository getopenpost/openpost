<script lang="ts">
	import { feedbackLabel, openFeedback } from '#lib/feedback-label.ts';
	import { segments } from '@openpost/ui/motion';
	import { externalHref } from '#lib/leave-app.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { tick, untrack } from 'svelte';
	import { isHostedEdition } from '#lib/edition.ts';

	import { errorStatus, toUserMessage } from '#lib/errors.ts';
	import { createFounderChat } from '#lib/query/founder-chat.svelte.ts';
	import FounderHistory from './founder-history.svelte';
	import { page } from '$app/state';
	import * as Panel from '@openpost/ui/components/panel';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Textarea } from '@openpost/ui/components/textarea';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ZoomableImage from './zoomable-image.svelte';
	import FeedbackMarkArea from '#lib/components/feedback-mark-area.svelte';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import {
		feedbackDiagnostics,
		type FeedbackDiagnosticsSnapshot
	} from '#lib/feedback-diagnostics.ts';
	import {
		captureViewport,
		encodeShot,
		markShot,
		type FeedbackArea,
		type FeedbackShot
	} from '#lib/feedback-capture.ts';
	import { isFeedbackShortcut } from '#lib/shortcuts.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { createQuery } from '@tanstack/svelte-query';
	import { feedbackConfigQueryOptions } from '@openpost/query-catalog';
	import { feedbackQueryAPI } from '#lib/query/feedback.ts';
	import { queryClient } from '#lib/query/client.ts';
	import Disclosure from '#lib/components/disclosure.svelte';

	const hosted = isHostedEdition();
	const chat = createFounderChat();
	const initialCategory = hosted ? 'question' : 'bug';
	type FeedbackCategory = 'question' | 'bug' | 'idea';
	const categories = $derived([
		...(hosted ? [['question', m.common_question()]] : []),
		['bug', m.feedback_category_bug()],
		['idea', m.feedback_category_idea()]
	]);

	type Step = 'idle' | 'capturing' | 'marking' | 'writing';

	const DEFAULT_MAX_SCREENSHOT_BYTES = 1_048_576;

	let step = $state<Step>('idle');
	let shot = $state.raw<FeedbackShot | null>(null);
	let area = $state.raw<FeedbackArea | null>(null);
	let remarking = false;
	let returnFocus: HTMLElement | null = null;
	let sending = $state(false);
	let error = $state('');
	let sentTo = $state('');
	let category = $state<FeedbackCategory>(initialCategory);
	let message = $state('');
	let messageField = $state<HTMLTextAreaElement | null>(null);
	let reattach = $state(false);
	let showDetails = $state(false);
	const detailsId = $props.id();
	let screenshotDataURL = $state('');
	let screenshotError = $state('');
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
	const chatEnabled = $derived(
		hosted &&
			!!config?.conversation_enabled &&
			!!config.conversation_recipient &&
			!feedbackConfigQuery.isError
	);
	const loading = $derived(feedbackConfigQuery.isPending || feedbackConfigQuery.isFetching);
	const visibleError = $derived(error || (readQueryErrorMessage(feedbackConfigQuery.error) ?? ''));
	const dialogOpen = $derived(ui.isFeedbackOpen && step === 'writing');

	$effect(() => {
		const requested = ui.isFeedbackOpen;
		untrack(() => {
			if (requested && step === 'idle') start();
			if (!requested && step !== 'idle') finish();
		});
	});

	function start() {
		returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		if (sentTo) resetForm();
		diagnosticsPreview = null;
		error = '';
		screenshotError = '';
		shot = null;
		area = null;
		remarking = false;
		clearScreenshot();
		recentProblems = feedbackDiagnostics.problemCount();
		if (hosted) {
			step = 'writing';
			return;
		}
		void captureScreenshot();
	}

	async function captureScreenshot() {
		step = 'capturing';
		remarking = hosted;
		screenshotError = '';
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
		const enabled = hosted ? loadedConfig?.conversation_enabled : loadedConfig?.enabled;
		step = captured && enabled ? 'marking' : 'writing';
	}

	function finish() {
		step = 'idle';
		shot = null;
		area = null;
		clearScreenshot();
		const target = returnFocus;
		returnFocus = null;
		requestAnimationFrame(() => {
			if (!ui.isFeedbackOpen && target?.isConnected) target.focus();
		});
	}

	function onkeydown(event: KeyboardEvent) {
		if (!isFeedbackShortcut(event)) return;
		event.preventDefault();
		openFeedback();
	}

	function handleOpenChange(isOpen: boolean) {
		if (!isOpen && step === 'writing' && !sending) ui.closeFeedback();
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

	function skipScreenshot() {
		area = null;
		remarking = false;
		clearScreenshot();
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
	}

	function clearScreenshot() {
		screenshotDataURL = '';
	}

	function resetForm() {
		showDetails = false;
		sentTo = '';
		error = '';
		category = initialCategory;
		message = '';
		reattach = false;
		diagnosticsPreview = null;
		clearScreenshot();
	}

	function focusComposer(event: Event) {
		if (!hosted || !messageField) return;
		event.preventDefault();
		if (!matchMedia('(pointer: coarse)').matches) messageField.focus({ preventScroll: true });
	}

	function restore(item: (typeof chat.messages)[number]) {
		error = '';
		message = item.text;
		reattach = item.has_screenshot || item.has_diagnostics;
		category = item.has_diagnostics ? 'bug' : initialCategory;
		showDetails = reattach;
		messageField?.focus();
	}

	async function submit() {
		const recipient = hosted ? config?.conversation_recipient : config?.recipient;
		if (!config || !recipient || sending || (hosted && !chatEnabled)) return;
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
				recipient,
				message: message.trim()
			};
			const workspaceID = workspaceCtx.currentWorkspace?.id;
			if ((hosted || config.includes_sender) && workspaceID) body.workspace_id = workspaceID;
			if (encodedScreenshot) {
				body.screenshot = { mime_type: 'image/jpeg', data: encodedScreenshot };
			}
			if (diagnosticsPreview) body.diagnostics = diagnosticsPreview;
			if (hosted) {
				await chat.send(body);
				resetForm();
				shot = null;
				area = null;
				screenshotError = '';
				return;
			}
			const {
				data,
				error: submitError,
				response
			} = await client.POST('/feedback', {
				body
			});
			if (response.status === 409) {
				await feedbackConfigQuery.refetch();
				error = m.feedback_recipient_changed();
				return;
			}
			if (!data?.queued) {
				throw new Error(submitError?.detail || m.feedback_send_failed());
			}
			sentTo = data.recipient;
		} catch (cause) {
			if (hosted && errorStatus(cause) === 409) await feedbackConfigQuery.refetch();
			error = hosted
				? toUserMessage(cause, m.founder_send_failed())
				: cause instanceof Error
					? cause.message
					: m.feedback_send_failed();
		} finally {
			sending = false;
			if (hosted && !error && !matchMedia('(pointer: coarse)').matches) {
				await tick();
				messageField?.focus();
			}
		}
	}
</script>

<svelte:window {onkeydown} />

{#snippet directEmail()}
	<p class="text-sm wrap-anywhere" dir="auto">
		{m.founder_email()}
		<a class="underline underline-offset-2" dir="ltr" href="mailto:rodrigo@openpo.st"
			>rodrigo@openpo.st</a
		>
	</p>
{/snippet}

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
	<FeedbackMarkArea
		{shot}
		onMark={finishMarking}
		onSkip={skipScreenshot}
		onCancel={cancelMarking}
	/>
{/if}

{#snippet messageInput()}
	<Textarea
		class={hosted
			? 'max-h-32 min-h-16 resize-none group-data-cramped/panel:max-h-16 group-data-cramped/panel:min-h-11'
			: 'min-h-28'}
		bind:ref={messageField}
		bind:value={message}
		oninput={(event) => {
			if (!event.currentTarget.value.trim()) reattach = false;
		}}
		dir="auto"
		maxlength={config?.max_message_characters}
		placeholder={category === 'question'
			? m.founder_question()
			: category === 'idea'
				? m.feedback_idea_placeholder()
				: m.feedback_message_placeholder()}
		aria-label={m.feedback_message()}
		required
	/>
{/snippet}
{#snippet details()}
	<RadioGroup.Root
		class={[
			'segments grid gap-1 rounded-lg bg-muted p-1',
			hosted ? 'grid-cols-[minmax(min-content,1fr)_1fr_1fr] sm:grid-cols-3' : 'grid-cols-2'
		]}
		{@attach segments}
		value={category}
		onValueChange={(value) => (category = value as FeedbackCategory)}
		aria-label={m.feedback_type()}
		disabled={sending}
	>
		{#each categories as option (option[0])}
			<label
				class={[
					'relative flex min-h-9 cursor-pointer items-center justify-center rounded-md px-1 text-xs font-medium break-words has-[[data-slot=radio-group-item]:focus-visible]:ring-2 has-[[data-slot=radio-group-item]:focus-visible]:ring-ring has-[[data-slot=radio-group-item]:focus-visible]:outline-none sm:text-sm pointer-coarse:min-h-11',
					category === option[0] ? 'text-foreground' : 'text-muted-foreground'
				]}
			>
				<RadioGroup.Item
					class="absolute inset-0 m-0 size-full cursor-pointer border-0 p-0 opacity-0 after:hidden"
					value={option[0]}
					aria-label={option[1]}
				/>{option[1]}
			</label>
		{/each}
	</RadioGroup.Root>

	{#if !hosted}{@render messageInput()}{/if}
	{#if screenshotDataURL}
		<div class="overflow-hidden rounded-lg border">
			<Dialog.Root>
				<Dialog.Trigger
					class="relative block w-full cursor-zoom-in bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
					aria-label={m.feedback_screenshot_preview()}
					disabled={sending}
				>
					<img
						src={screenshotDataURL}
						alt={m.feedback_screenshot()}
						class="max-h-[min(20dvh,13rem)] w-full object-contain"
					/>
					<span class="absolute end-2 bottom-2 rounded-md border bg-background p-1.5 shadow-sm">
						<ProtectedIcon icon="editor-zoom-in" class="size-4" />
					</span>
				</Dialog.Trigger>
				<Dialog.Content class="gap-2 p-3 sm:max-h-[calc(100dvh-2rem)] sm:max-w-[min(90vw,70rem)]">
					<Dialog.Header class="min-h-8 justify-center">
						<Dialog.Title class="pe-10 text-sm">{m.compose_image_preview()}</Dialog.Title>
					</Dialog.Header>
					<ZoomableImage src={screenshotDataURL} alt={m.feedback_screenshot()} />
				</Dialog.Content>
			</Dialog.Root>
			<div class="flex flex-wrap items-center justify-between gap-x-1 border-t px-1 py-0.5">
				<Button type="button" variant="ghost" size="sm" onclick={markAgain}>
					<ThemeIcon role="edit" class="size-4" />
					{m.feedback_mark_again()}
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					aria-label={m.feedback_screenshot_remove()}
					onclick={clearScreenshot}
				>
					<ThemeIcon role="remove" class="size-4" />{m.common_remove()}
				</Button>
			</div>
			<p class="px-3 pb-2.5 text-xs leading-5 text-muted-foreground">
				{m.feedback_screenshot_privacy()}
			</p>
		</div>
	{:else if shot || hosted}
		<Button
			type="button"
			variant="outline"
			size="sm"
			onclick={shot ? markAgain : captureScreenshot}
		>
			<ThemeIcon role="image" class="size-4" />
			{m.feedback_screenshot()}
		</Button>
	{/if}
	{#if screenshotError}
		<p class="text-xs text-destructive">{screenshotError}</p>
	{/if}

	{#if !hosted || category === 'bug' || diagnosticsPreview}
		<div class="space-y-2">
			<label class="flex cursor-pointer items-start gap-3">
				<Checkbox
					class="mt-0.5"
					checked={!!diagnosticsPreview}
					onCheckedChange={(checked) => {
						diagnosticsPreview = checked
							? feedbackDiagnostics.snapshot(page.url.pathname, page.route.id ?? '')
							: null;
					}}
				/>
				<span>
					<span class="block text-sm font-medium">{m.feedback_diagnostics()}</span>
					<span class="mt-0.5 block text-xs leading-5 text-muted-foreground">
						{#if recentProblems > 0}
							{m.feedback_diagnostics_recent({ count: recentProblems })}
						{:else}
							{m.feedback_diagnostics_summary()}
						{/if}
					</span>
				</span>
			</label>
			{#if diagnosticsPreview}
				<Disclosure
					summary={m.feedback_diagnostics_preview()}
					class="ms-7 rounded-md bg-muted/45 p-2 text-xs"
				>
					<pre class="mt-2 max-h-40 overflow-auto break-all whitespace-pre-wrap">{JSON.stringify(
							diagnosticsPreview,
							null,
							2
						)}</pre>
				</Disclosure>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet sendButton()}
	<Button type="submit" disabled={sending || !message.trim()}>
		{#if hosted && !sending}<ThemeIcon role="send" class="size-4" />{/if}
		{#if sending}<ProtectedIcon
				icon="loading"
				class="me-2 size-4 animate-spin motion-reduce:animate-none"
			/>{/if}
		{hosted
			? sending
				? m.founder_sending()
				: m.founder_send()
			: sending
				? m.feedback_sending()
				: m.feedback_send()}
	</Button>
{/snippet}

{#snippet feedback()}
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
		{#if hosted}{@render directEmail()}{/if}
	{:else if hosted && !chatEnabled}
		{@render directEmail()}
	{:else if !hosted && !config.enabled}
		<div class="space-y-4 py-2">
			<InlineNotice tone="info">
				<p class="font-medium">{m.feedback_disabled_title()}</p>
				<p class="mt-1 text-muted-foreground">{m.feedback_disabled_body()}</p>
			</InlineNotice>
			{#if externalHref(config.support_url)}
				<Button href={externalHref(config.support_url)} target="_blank" rel="noreferrer">
					{m.feedback_open_support()}
					<ThemeIcon role="external-link" class="ms-2 size-4" />
				</Button>
			{/if}
		</div>
	{:else if sentTo}
		<div class="space-y-5 py-4 text-center">
			<ProtectedIcon icon="success" class="mx-auto size-10 text-success-foreground" />
			<div>
				<h3 class="font-medium">{m.feedback_success_title()}</h3>
				<p class="mt-1 text-sm wrap-anywhere text-muted-foreground" dir="auto">
					{m.feedback_success_body({ recipient: sentTo })}
				</p>
			</div>
			<div class="flex flex-wrap justify-center gap-2">
				<Button variant="outline" onclick={resetForm}>{m.feedback_send_another()}</Button>
				<Button onclick={() => ui.closeFeedback()}>{m.common_done()}</Button>
			</div>
		</div>
	{:else}
		<form
			class={hosted
				? 'flex min-h-0 flex-col gap-3 border-t px-(--panel-padding) pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] group-data-cramped/panel:gap-1 group-data-cramped/panel:py-2'
				: 'flex min-h-0 flex-1 flex-col gap-3'}
			onsubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<fieldset disabled={sending} class="contents">
				{#if hosted}
					{#if showDetails && config?.conversation_attachments !== false}
						<div
							id={detailsId}
							class="max-h-[min(34dvh,20rem)] min-h-0 space-y-3 overflow-y-auto overscroll-contain p-1 group-data-cramped/panel:max-h-20"
						>
							{@render details()}
						</div>
					{/if}
					{#if !showDetails && (diagnosticsPreview || screenshotDataURL)}
						<p class="text-xs font-medium">
							{[
								screenshotDataURL && m.founder_screenshot(),
								diagnosticsPreview && m.founder_diagnostics()
							]
								.filter(Boolean)
								.join(' · ')}
						</p>
					{/if}
					{@render messageInput()}
					{#if reattach && message.trim()}<p role="status" class="text-xs text-muted-foreground">
							{m.founder_reattach()}
						</p>{/if}
				{:else}
					<div
						class="-mx-1 min-h-24 min-w-0 space-y-3 overflow-y-auto overscroll-contain px-1 py-1"
					>
						{@render details()}
					</div>
				{/if}
			</fieldset>
			{#if error}
				<InlineNotice tone="error" size={hosted ? 'compact' : 'default'}
					><span dir="auto">{error}</span></InlineNotice
				>
			{/if}

			{#if hosted}
				<div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
					{#if config?.conversation_attachments !== false}
						<Button
							type="button"
							multiline
							class="me-auto min-h-10 max-w-full text-start max-sm:px-2"
							title={m.founder_details()}
							variant={showDetails ? 'secondary' : 'ghost'}
							disabled={sending}
							aria-expanded={showDetails}
							aria-controls={showDetails ? detailsId : undefined}
							onclick={() => (showDetails = !showDetails)}
						>
							<ThemeIcon role="image" class="size-4 shrink-0" />
							<span class="min-w-0 wrap-anywhere max-sm:sr-only">{m.founder_details()}</span>
							<ThemeIcon
								role="chevron-down"
								class={['size-4 shrink-0', !showDetails && 'rotate-180']}
							/>
						</Button>
					{/if}
					{@render sendButton()}
				</div>
			{:else}
				<Dialog.Footer class="shrink-0 border-t pt-3">
					<Button
						type="button"
						variant="outline"
						disabled={sending}
						onclick={() => ui.closeFeedback()}
					>
						{m.common_cancel()}
					</Button>

					{@render sendButton()}
				</Dialog.Footer>
			{/if}
		</form>
	{/if}
{/snippet}

{#if hosted}
	<Panel.Root open={dialogOpen} onOpenChange={handleOpenChange} onBeforeClose={() => !sending}>
		<Panel.Content
			size="lg"
			class="max-sm:h-[92dvh] [&>[role=alert]]:mx-(--panel-padding)"
			onOpenAutoFocus={focusComposer}
			data-feedback-ignore
			overlayProps={{ 'data-feedback-ignore': '' }}
		>
			<Panel.Header
				class="border-b group-data-cramped/panel:[&_[data-slot=panel-description]]:hidden max-sm:[&_[data-slot=panel-description]]:text-xs"
				title={feedbackLabel()}
				description={chatEnabled
					? m.founder_reply()
					: !loading || config
						? m.founder_unavailable()
						: undefined}
				showCloseButton={!sending}
			/>
			{#if chatEnabled || chat.messages.length}
				<FounderHistory
					{chat}
					onRestore={chatEnabled &&
					!sending &&
					!message.trim() &&
					!screenshotDataURL &&
					!diagnosticsPreview
						? restore
						: undefined}
				/>
			{/if}

			{#if chatEnabled && !chat.messages.length && !chat.loading}
				<Panel.Body class="pt-5"
					><div class="max-w-[90%] space-y-1">
						<p class="text-xs font-medium">{m.founder_name()}</p>
						<p dir="auto" class="rounded-xl rounded-ss-sm bg-muted px-4 py-3 text-sm/relaxed">
							{m.founder_welcome()}
						</p>
					</div></Panel.Body
				>
			{/if}
			{#if chatEnabled}
				{@render feedback()}
			{:else}
				<Panel.Body class="pt-4">{@render feedback()}</Panel.Body>
			{/if}
		</Panel.Content>
	</Panel.Root>
{:else}
	<Dialog.Root open={dialogOpen} onOpenChange={handleOpenChange}>
		<Dialog.Content
			mobileLayout="fullscreen"
			class="flex flex-col overflow-y-auto sm:max-w-xl"
			onOpenAutoFocus={focusComposer}
			showCloseButton={!sending}
			escapeKeydownBehavior={sending ? 'ignore' : 'close'}
			interactOutsideBehavior={sending ? 'ignore' : 'close'}
			data-feedback-ignore
			overlayProps={{ 'data-feedback-ignore': '' }}
		>
			<Dialog.Header>
				<Dialog.Title>{feedbackLabel()}</Dialog.Title>
				{#if config?.enabled && config.recipient && !sentTo}
					<Dialog.Description class="wrap-anywhere"
						>{config.includes_sender
							? m.feedback_recipient_with_sender({ recipient: config.recipient })
							: m.feedback_recipient({ recipient: config.recipient })}</Dialog.Description
					>
				{/if}
			</Dialog.Header>
			{@render feedback()}
		</Dialog.Content>
	</Dialog.Root>
{/if}
