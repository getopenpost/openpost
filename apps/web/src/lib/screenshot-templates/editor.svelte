<script lang="ts">
	import { formatShortcut } from '#lib/shortcuts.ts';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { cn } from '#lib/utils.ts';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import EditorHeader from '#lib/components/editor-header.svelte';
	import { ToolbarGroup } from '#lib/components/editor-density/index.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import { EditorHistory } from '#lib/editor-history.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { editorHandoffReturnURL } from '#lib/editor-handoff.ts';
	import { completeImageEditorReturnToken } from '#lib/image-editor/api.ts';
	import { LivePreview } from '#lib/live-preview.svelte.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		mediaQueryKeys,
		type ScreenshotDesign,
		type ScreenshotDocument
	} from '@openpost/query-catalog';
	import {
		createScreenshotDesign,
		saveScreenshotDesign,
		exportScreenshotDesign,
		previewScreenshot,
		type ScreenshotPreviewImage,
		ScreenshotSaveError
	} from './api';
	import { templateName, TEMPLATE_WIDTH, EXPORT_SCALE } from './document';
	import { downloadScreenshot, screenshotFilename } from './download';
	import ServerPreview from './server-preview.svelte';
	import TextField from './text-field.svelte';
	import ConversationFields from './conversation-fields.svelte';
	import ReceiptFields from './receipt-fields.svelte';
	import StatusFields from './status-fields.svelte';
	import MemeFields from './meme-fields.svelte';
	import { memeInput } from './meme';
	import { memeGeneratorAPI, memePreviewDataURL } from '#lib/meme-generator/api.ts';
	import type { MemeGeneratorAPI } from '#lib/meme-generator/types.ts';
	import type { MediaUploadResult } from '#lib/media-upload-client.ts';
	let {
		design,
		returnToken = '',
		onAttach,
		onBack,
		onCopy,
		memeAPI = memeGeneratorAPI
	}: {
		design: ScreenshotDesign;
		returnToken?: string;
		onAttach?: (media: MediaUploadResult) => Promise<boolean>;
		onBack?: () => void;
		onCopy?: (design: ScreenshotDesign) => void;
		memeAPI?: MemeGeneratorAPI;
	} = $props();
	let memePreview = $state('');
	let memePreviewError = $state('');
	let memePreviewLoading = $state(false);
	let previewRetry = $state(0);
	const initial = untrack(() => design);
	let doc = $state.raw<ScreenshotDocument>(initial.document);
	let saved = $state(JSON.stringify(initial.document));
	let revision = $state(initial.revision);
	let saving = $state(false);
	let busy = $state(false);
	let error = $state('');
	let retryAction: () => Promise<void> = save;
	let conflict = $state(false);
	let fields = $state<HTMLElement | null>(null);
	let stage = $state<HTMLElement | null>(null);
	/** The bubble or row whose field has focus, outlined in the picture. */
	let activeRegion = $state('');
	const narrowScreen = new MediaQuery('(max-width: 1023px)');
	const viewportIsNarrow = $derived(narrowScreen.current);
	let historyVersion = $state(0);
	const history = new EditorHistory<ScreenshotDocument>((value) => structuredClone(value));
	const dirty = $derived(JSON.stringify(doc) !== saved);
	const canUndo = $derived(historyVersion >= 0 && history.canUndo);
	const canRedo = $derived(historyVersion >= 0 && history.canRedo);
	const canEdit = $derived(
		design.can_edit && workspaceCtx.currentWorkspace?.id === design.workspace_id
	);
	let viewportWidth = $state(600);
	// LivePreview always renders the newest requested key, so the document
	// recorded with that key is the one to send.
	let requested: { key: string; document: ScreenshotDocument } | null = null;
	const preview = new LivePreview<ScreenshotPreviewImage>((key, signal) => {
		if (!requested || requested.key !== key) throw new Error(m.preview_load_failed());
		return previewScreenshot(initial.workspace_id, requested.document, EXPORT_SCALE, signal);
	});
	let savePromise: Promise<void> | undefined;
	let mounted = true;
	const exportController = new AbortController();
	const scale = $derived(Math.min(1, Math.max(0.1, (viewportWidth - 40) / TEMPLATE_WIDTH)));
	const previewRejected = $derived(preview.error?.status === 422);
	const previewRejectionMessage = $derived(
		doc.frame === 'natural' ? m.templates_too_tall() : m.templates_overflow()
	);
	const previewHeight = $derived(
		preview.current ? preview.current.height / preview.current.scale : 0
	);
	const backURL = $derived(
		resolveAppPath(
			`/templates${returnToken ? `?return_token=${encodeURIComponent(returnToken)}` : ''}`
		)
	);
	let lastExport:
		| {
				documentJSON: string;
				revision: number;
				mediaID: string;
				media: MediaUploadResult;
		  }
		| undefined;

	$effect(() => {
		if (doc.meme) {
			preview.request(null);
			return;
		}
		const key = JSON.stringify({ workspace: initial.workspace_id, document: doc });
		requested = { key, document: doc };
		preview.request(key);
	});
	$effect(() => {
		const meme = doc.meme;
		void previewRetry;
		if (!meme) return;
		const controller = new AbortController();
		memePreviewLoading = true;
		memePreviewError = '';
		const timer = setTimeout(async () => {
			try {
				const result = await memeAPI.preview({
					...memeInput(initial.workspace_id, meme, controller.signal),
					format: 'webp'
				});
				if (!controller.signal.aborted) memePreview = memePreviewDataURL(result);
			} catch (cause) {
				if (!controller.signal.aborted)
					memePreviewError =
						cause instanceof Error ? cause.message : m.meme_generator_preview_failed();
			} finally {
				if (!controller.signal.aborted) memePreviewLoading = false;
			}
		}, 320);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});
	const exportUnavailable = $derived(!!doc.meme && (!!memePreviewError || !memePreview));

	function update(next: ScreenshotDocument, key?: string) {
		if (!canEdit || busy) return;
		history.checkpointShared(m.templates_edit(), doc, next, JSON.stringify(next).length * 2, key);
		doc = next;
		historyVersion++;
	}
	function undo() {
		if (!canEdit || busy) return;
		doc = history.undo(doc);
		historyVersion++;
	}
	function redo() {
		if (!canEdit || busy) return;
		doc = history.redo(doc);
		historyVersion++;
	}
	function failure(cause: unknown, retry: () => Promise<void> = save) {
		retryAction = retry;
		error = cause instanceof Error ? cause.message : m.templates_save_failed();
		conflict = cause instanceof ScreenshotSaveError && cause.status === 409;
	}
	export async function flush(): Promise<boolean> {
		if (busy) return false;
		try {
			await save();
			return !dirty;
		} catch {
			return false;
		}
	}
	async function save(): Promise<void> {
		if (savePromise) return savePromise;
		if (!dirty || !canEdit) return;
		saving = true;
		error = '';
		savePromise = (async () => {
			while (mounted && JSON.stringify(doc) !== saved) {
				const snapshot = doc;
				const response = await saveScreenshotDesign(
					initial.workspace_id,
					initial.id,
					revision,
					snapshot
				);
				revision = response.revision;
				saved = JSON.stringify(snapshot);
			}
		})();
		try {
			await savePromise;
		} catch (cause) {
			failure(cause);
			throw cause;
		} finally {
			saving = false;
			savePromise = undefined;
		}
	}
	$effect(() => {
		const current = doc;
		if (!canEdit || error || !dirty || busy) return;
		const timer = setTimeout(() => {
			void current;
			void save().catch(() => {});
		}, 650);
		return () => clearTimeout(timer);
	});
	onMount(() =>
		workspaceCtx.registerWorkspaceSwitchGuard(async () => {
			if (busy) return false;
			try {
				await save();
				return !dirty;
			} catch {
				return false;
			}
		})
	);
	onDestroy(() => {
		mounted = false;
		preview.dispose();
		exportController.abort();
	});
	beforeNavigate((navigation) => {
		if (navigation.shallow && navigation.type === 'goto') return;
		if (!dirty && !busy) return;
		if (navigation.willUnload) {
			navigation.cancel();
			return;
		}
		navigation.cancel();
		if (busy || !navigation.to) return;
		const target = navigation.to.url;
		void save()
			.then(() => {
				if (!dirty) void goto(target);
			})
			.catch(() => {});
	});
	async function copy() {
		if (!canEdit || busy) return;
		busy = true;
		error = '';
		try {
			const next = await createScreenshotDesign(initial.workspace_id, doc);
			if (onCopy) {
				saved = JSON.stringify(doc);
				onCopy(next);
				return;
			}
			saved = JSON.stringify(doc);
			busy = false;
			await goto(
				resolveAppPath(
					`/templates/${next.id}${returnToken ? `?return_token=${encodeURIComponent(returnToken)}` : ''}`
				)
			);
		} catch (cause) {
			failure(cause, copy);
		} finally {
			busy = false;
		}
	}
	let exportMenuOpen = $state(false);
	async function exportImage(destination: 'download' | 'media' | 'publication') {
		if (busy || previewRejected || exportUnavailable) return;
		exportMenuOpen = false;
		busy = true;
		error = '';
		try {
			if (canEdit) await save();
			await tick();
			const snapshot = doc;
			const snapshotJSON = JSON.stringify(snapshot);
			if (destination === 'download' && !snapshot.meme) {
				// Downloads need no saved media, so viewers can download too.
				const image = await previewScreenshot(
					initial.workspace_id,
					snapshot,
					EXPORT_SCALE,
					exportController.signal,
					'png'
				);
				if (!mounted) return;
				downloadScreenshot(await (await fetch(image.url)).blob(), snapshot.title);
				showToast(m.image_editor_export_downloaded(), 'success');
				return;
			}
			if (!canEdit) throw new Error(m.image_editor_read_only());
			if (lastExport?.documentJSON !== snapshotJSON || lastExport.revision !== revision) {
				const media = snapshot.meme
					? (
							await memeAPI.render({
								...memeInput(initial.workspace_id, snapshot.meme, exportController.signal),
								filename: screenshotFilename(snapshot.title).replace(
									/\.png$/,
									`.${snapshot.meme.format}`
								)
							})
						).media
					: await exportScreenshotDesign(initial.id, revision);
				lastExport = { documentJSON: snapshotJSON, revision, mediaID: media.id, media };
			}
			if (!mounted || !lastExport || workspaceCtx.currentWorkspace?.id !== initial.workspace_id)
				return;
			await queryClient.invalidateQueries({ queryKey: mediaQueryKeys.all(initial.workspace_id) });
			if (destination === 'download') {
				const response = await fetch(`/media/${encodeURIComponent(lastExport.mediaID)}`, {
					signal: exportController.signal
				});
				if (!response.ok) throw new Error(m.image_editor_export_failed());
				downloadScreenshot(await response.blob(), snapshot.title, snapshot.meme?.format);
				showToast(m.image_editor_export_downloaded(), 'success');
				return;
			}
			if (destination === 'media') {
				showToast(m.templates_saved_media(), 'success');
				return;
			}
			if (onAttach) {
				if (!(await onAttach(lastExport.media))) throw new Error(m.meme_generator_attach_failed());
				return;
			}
			let target = resolveAppPath(
				`/?workspace_id=${encodeURIComponent(initial.workspace_id)}&media_id=${encodeURIComponent(lastExport.mediaID)}`
			);
			if (returnToken) {
				const returnURL = await completeImageEditorReturnToken(returnToken, '', [
					lastExport.mediaID
				]);
				target = resolveAppPath(
					`${returnURL}${returnURL.includes('?') ? '&' : '?'}image_editor_return=${encodeURIComponent(returnToken)}`
				);
			}
			busy = false;
			await goto(target);
		} catch (cause) {
			if (mounted) failure(cause, () => exportImage(destination));
		} finally {
			busy = false;
		}
	}
	// Selectable regions are named by their content, as the bubbles they cover.
	function regionLabel(id: string): string {
		const messages = doc.conversation?.messages ?? [];
		const index = messages.findIndex((message) => message.id === id);
		if (index >= 0)
			return messages[index].text.trim() || m.templates_message_photo({ number: index + 1 });
		const item = doc.receipt?.items?.find((row) => row.id === id);
		if (item) return item.name.trim() || m.templates_item();
		const update = doc.status_page?.updates?.find((row) => row.id === id);

		if (update)
			return (
				[update.stage, update.text]
					.map((part) => part?.trim())
					.filter(Boolean)
					.join(' · ') || m.common_edit()
			);

		return m.common_edit();
	}
	async function focusField(id: string) {
		const field = document.getElementById(`field-${id}`);
		const control = field?.querySelector<HTMLTextAreaElement | HTMLInputElement>('textarea,input');
		control?.focus();
		control?.scrollIntoView({ block: 'center', behavior: 'instant' });
	}
	function fieldFocused(event: FocusEvent) {
		const target = event.target;
		activeRegion =
			target instanceof Element
				? (target.closest('[id^="field-"]')?.id.slice('field-'.length) ?? '')
				: '';
	}
	// Keep what is being written in view when the picture is taller than its stage.
	$effect(() => {
		const region = preview.current?.regions.find((candidate) => candidate.id === activeRegion);
		if (!region) return;
		stage?.querySelector(`[data-region="${CSS.escape(region.id)}"]`)?.scrollIntoView({
			block: 'nearest',
			behavior: 'instant'
		});
	});
	// A fresh design opens on its first words, selected, so typing replaces the example.
	onMount(() => {
		if (!canEdit || revision !== 1 || !matchMedia('(pointer: fine)').matches) return;
		const first = fields?.querySelector<HTMLTextAreaElement>('textarea');
		first?.focus({ preventScroll: true });
		first?.select();
	});
	function keyboard(event: KeyboardEvent) {
		if (!(event.metaKey || event.ctrlKey)) return;
		if (event.key.toLowerCase() === 's') {
			event.preventDefault();
			void save().catch(() => {});
			return;
		}
		const target = event.target;
		if (
			target instanceof HTMLElement &&
			(target.matches('input,textarea') || target.isContentEditable)
		)
			return;
		if (event.key.toLowerCase() === 'z') {
			event.preventDefault();
			if (event.shiftKey) redo();
			else undo();
		}
	}
	async function cancelHandoff() {
		const target = editorHandoffReturnURL(returnToken, 'image', 'cancelled');
		if (target) {
			await save();
			await goto(resolveAppPath(target));
		}
	}
</script>

<svelte:window onkeydown={keyboard} />

{#snippet shape(ratio: string, fit = false)}
	<span
		class={['block w-3 rounded-[2px] border border-current', fit && 'border-dashed']}
		style:aspect-ratio={ratio}
	></span>
{/snippet}
{#snippet natural()}{@render shape('4 / 5', true)}{/snippet}
{#snippet square()}{@render shape('1')}{/snippet}
{#snippet portrait()}{@render shape('4 / 5')}{/snippet}
{#snippet light()}<span class="block size-3 rounded-full border border-current"></span>{/snippet}
{#snippet dark()}<span class="block size-3 rounded-full bg-current"></span>{/snippet}
{#snippet small()}<span class="text-[10px] leading-none">A</span>{/snippet}
{#snippet normal()}<span class="text-[13px] leading-none">A</span>{/snippet}
{#snippet large()}<span class="text-[16px] leading-none">A</span>{/snippet}

{#snippet nameField(className: string)}
	<Input
		class={cn(
			'min-w-0 truncate border-transparent bg-transparent px-2 font-medium shadow-none hover:border-field-border',
			className
		)}
		aria-label={m.templates_design_name()}
		value={doc.title}
		maxlength={150}
		dir="auto"
		disabled={!canEdit || busy}
		oninput={(event) => update({ ...doc, title: event.currentTarget.value }, 'title')}
	/>
{/snippet}

<div
	class="template-editor editor-density flex min-h-0 flex-1 flex-col"
	class:embedded={!!onAttach}
	aria-busy={busy}
>
	<EditorHeader>
		{#snippet identity()}<Button
				href={onBack ? undefined : backURL}
				onclick={onBack
					? async () => {
							await save()
								.then(() => onBack?.())
								.catch(failure);
						}
					: undefined}
				variant="ghost"
				size={viewportIsNarrow ? 'icon-sm' : 'sm'}
				aria-label={m.common_back()}
				><ThemeIcon role="arrow-left" class="size-4" />{#if !viewportIsNarrow}<span
						>{m.common_templates()}</span
					>{/if}</Button
			>{/snippet}
		{#snippet workspaces()}{#if !viewportIsNarrow}{@render nameField(
					'h-8 w-auto field-sizing-content max-w-72 text-center'
				)}{/if}{/snippet}
		{#snippet actions()}<span
				class={viewportIsNarrow ? 'sr-only' : 'me-1 max-w-24 truncate'}
				role="status"
				>{saving ? m.common_saving() : dirty ? m.templates_unsaved() : m.image_editor_saved()}</span
			>{#if canEdit}<ToolbarGroup ariaLabel={m.templates_history()}
					><Button
						size="icon-sm"
						variant="ghost"
						disabled={!canUndo || busy}
						onclick={undo}
						aria-label={m.common_undo()}><ThemeIcon role="undo" class="size-3.5" /></Button
					><Button
						size="icon-sm"
						variant="ghost"
						class="max-[359px]:hidden"
						disabled={!canRedo || busy}
						onclick={redo}
						aria-label={m.common_redo()}><ThemeIcon role="redo" class="size-3.5" /></Button
					></ToolbarGroup
				>{/if}
			{#if (!viewportIsNarrow || !canEdit) && (!doc.meme || canEdit)}
				<Button
					variant="outline"
					size="sm"
					disabled={busy || exportUnavailable || previewRejected}
					onclick={() => exportImage('download')}
				>
					<ThemeIcon role="download" class="size-3.5" />{m.common_download()}
				</Button>
			{/if}
			{#if canEdit}
				{#if !viewportIsNarrow}<Button
						variant="outline"
						size="sm"
						disabled={busy || exportUnavailable || previewRejected}
						onclick={() => exportImage('media')}>{m.common_save_to_media()}</Button
					>{:else}
					<DropdownMenu.Root bind:open={exportMenuOpen}>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									variant="ghost"
									size="icon-sm"
									aria-label={m.common_more_actions()}
								>
									<ThemeIcon role="more-horizontal" class="size-4" />
								</Button>{/snippet}</DropdownMenu.Trigger
						><DropdownMenu.Content align="end">
							<DropdownMenu.Item
								disabled={busy || exportUnavailable || previewRejected}
								onclick={() => exportImage('download')}
							>
								<ThemeIcon role="download" class="size-4" />{m.common_download()}
							</DropdownMenu.Item>

							<DropdownMenu.Item
								disabled={busy || exportUnavailable || previewRejected}
								onclick={() => exportImage('media')}
							>
								<ThemeIcon role="media" class="size-4" />{m.common_save_to_media()}
							</DropdownMenu.Item>
						</DropdownMenu.Content>
					</DropdownMenu.Root>
				{/if}
				<Button
					size="sm"
					disabled={busy || exportUnavailable || previewRejected}
					onclick={() => exportImage('publication')}
				>
					{returnToken
						? m.templates_return_publication()
						: onAttach
							? m.templates_add_publication()
							: m.video_editor_use_in_post()}
				</Button>
			{/if}{/snippet}
	</EditorHeader>
	{#if error}<div class="p-3">
			<InlineNotice tone="error" message={conflict ? m.templates_conflict() : error}
				>{#snippet actions()}<Button
						variant="outline"
						size="sm"
						disabled={busy}
						onclick={() => retryAction().catch(() => {})}>{m.common_retry()}</Button
					>{#if canEdit}<Button variant="outline" size="sm" disabled={busy} onclick={copy}
							>{m.image_editor_save_copy()}</Button
						>{/if}{/snippet}</InlineNotice
			>
		</div>{/if}
	{#if !canEdit}<InlineNotice message={m.image_editor_read_only()} />{/if}
	{#if previewRejected}<div class="px-3 py-2">
			<InlineNotice tone="warning" message={previewRejectionMessage} />
		</div>{:else if preview.error}<div class="px-3 py-2">
			<InlineNotice tone="error" message={preview.error.message}
				>{#snippet actions()}<Button variant="outline" size="sm" onclick={() => preview.retry()}
						>{m.common_retry()}</Button
					>{/snippet}</InlineNotice
			>
		</div>{/if}
	<div class="editor-body min-h-0 flex-1">
		<section
			class="preview-panel flex min-h-0 min-w-0 flex-col bg-muted/40"
			aria-label={m.compose_preview()}
		>
			{#if !doc.meme}
				<div class="flex items-center justify-center gap-1 p-2 sm:gap-2 lg:gap-3 lg:p-3">
					<SegmentedControl
						fill={false}
						class="h-8 shrink-0 [&_button]:w-9 [&_button]:min-w-0!"
						label={m.common_appearance()}
						value={doc.appearance === 'dark' ? 'dark' : 'light'}
						disabled={!canEdit || busy}
						options={[
							{ value: 'light', label: m.image_editor_light(), icon: light },
							{ value: 'dark', label: m.common_dark(), icon: dark }
						]}
						onchange={(appearance) => update({ ...doc, appearance })}
					/>
					<SegmentedControl
						fill={false}
						class="h-8 shrink-0 [&_button]:w-9 [&_button]:min-w-0!"
						label={m.templates_frame()}
						value={doc.frame}
						disabled={!canEdit || busy}
						options={[
							{ value: 'natural', label: m.templates_natural(), icon: natural },
							{ value: 'square', label: m.common_square_1_1(), icon: square },
							{ value: 'portrait', label: m.common_portrait_4_5(), icon: portrait }
						]}
						onchange={(frame) => update({ ...doc, frame })}
					/>
					<SegmentedControl
						fill={false}
						class="h-8 shrink-0 [&_button]:w-9 [&_button]:min-w-0!"
						label={m.templates_text_size()}
						value={doc.text_size}
						disabled={!canEdit || busy}
						options={[
							{ value: 'small', label: m.templates_small(), icon: small },
							{ value: 'normal', label: m.templates_normal(), icon: normal },
							{ value: 'large', label: m.templates_large(), icon: large }
						]}
						onchange={(text_size) => update({ ...doc, text_size })}
					/>
				</div>
			{/if}
			<div bind:this={stage} class="min-h-0 flex-1 overflow-y-auto">
				{#if doc.meme}
					<div
						class="flex h-full flex-col items-center justify-center gap-3 p-3 lg:p-6"
						aria-busy={memePreviewLoading}
					>
						{#if memePreviewError}<InlineNotice tone="error" message={memePreviewError}
								>{#snippet actions()}<Button variant="outline" onclick={() => previewRetry++}
										>{m.common_retry()}</Button
									>{/snippet}</InlineNotice
							>{/if}
						{#if memePreview}<img
								src={memePreview}
								alt={doc.meme.alt_text || doc.title}
								class={[
									'min-h-0 max-w-full object-contain transition-opacity duration-150',
									memePreviewLoading && 'opacity-70 delay-300'
								]}
							/>{:else if !memePreviewError}<Skeleton class="aspect-square h-full max-h-96" />{/if}
					</div>
				{:else}
					<div bind:clientWidth={viewportWidth} class="flex flex-col items-center pb-5">
						{#if preview.current}<div
								class="relative shrink-0"
								style:width="{TEMPLATE_WIDTH * scale}px"
								style:height="{previewHeight * scale}px"
								dir="ltr"
							>
								<div
									class="absolute start-0 top-0 origin-top-left"
									style:transform="scale({scale})"
								>
									<ServerPreview
										image={preview.current}
										alt={doc.title}
										onselect={focusField}
										label={regionLabel}
										pending={preview.pending}
										active={activeRegion}
									/>
								</div>
							</div>
							<p class="mt-3 text-xs text-muted-foreground tabular-nums">
								{preview.current.width} × {preview.current.height} px
							</p>{/if}
					</div>
				{/if}
			</div>
		</section>
		<aside
			bind:this={fields}
			class="fields-panel min-w-0 overflow-y-auto border-s bg-card"
			aria-label={m.settings_instance_content()}
			onfocusin={fieldFocused}
			onfocusout={() => (activeRegion = '')}
		>
			<fieldset disabled={!canEdit || busy} class="min-w-0 space-y-5 p-4">
				{#if doc.meme}<MemeFields
						workspaceId={design.workspace_id}
						value={doc.meme}
						onchange={(meme, key) => update({ ...doc, meme }, key)}
					/>{:else if doc.conversation}<ConversationFields
						workspaceId={design.workspace_id}
						value={doc.conversation}
						onchange={(conversation, key) => update({ ...doc, conversation }, key)}
					/>{:else if doc.receipt}<ReceiptFields
						value={doc.receipt}
						onchange={(receipt, key) => update({ ...doc, receipt }, key)}
					/>{:else if doc.status_page}<StatusFields
						value={doc.status_page}
						onchange={(status_page, key) => update({ ...doc, status_page }, key)}
					/>{/if}
				{#if viewportIsNarrow}
					<TextField
						label={m.templates_design_name()}
						value={doc.title}
						maxlength={150}
						oninput={(title) => update({ ...doc, title }, 'title')}
					/>
				{/if}
			</fieldset>
			{#if returnToken}<div class="border-t p-4">
					<Button
						variant="outline"
						class="w-full"
						disabled={busy}
						onclick={() => cancelHandoff().catch(failure)}>{m.common_cancel()}</Button
					>
				</div>{/if}
		</aside>
	</div>
</div>

<style>
	.template-editor {
		height: 100dvh;
		min-height: 440px;
	}
	.template-editor.embedded {
		height: 100%;
		min-height: 0;
	}
	.editor-body {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(300px, 380px);
	}
	/* The picture stays in sight above its fields while people type. */
	@media (max-width: 1023px) {
		.editor-body {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: minmax(0, 44%) minmax(0, 1fr);
		}
		.fields-panel {
			border-inline-start: 0;
			border-top: 1px solid var(--border);
		}
	}
	@media (max-width: 767px) {
		/* The workspace header and tab bar take their own height on phones. */
		.template-editor:not(.embedded) {
			flex: none;
			height: calc(
				100dvh - 3rem - env(safe-area-inset-top) - var(--mobile-bottom-nav-clearance, 0px)
			);
		}
	}
</style>
