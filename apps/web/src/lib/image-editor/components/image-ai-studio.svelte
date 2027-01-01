<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { toUserMessage } from '#lib/errors.ts';
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import { createQuery, type CreateQueryResult } from '@tanstack/svelte-query';
	import {
		mediaGenerationProvider,
		OpenPostQueryError,
		type ImageGenerationConfig
	} from '@openpost/query-catalog';
	import * as Sheet from '@openpost/ui/components/sheet';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import AppSelect from '#lib/components/app-select.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ConnectDialog from '#lib/components/media-generation/connect-dialog.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { auth } from '#lib/stores/auth.ts';
	import { notificationInbox } from '#lib/stores/notifications.svelte.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { queryMediaMetadata } from '#lib/query/media.ts';
	import {
		imageGenerationHistoryQuery,
		createImageGeneration,
		type ImageGenerationRequest,
		type ImageGenerationRun
	} from '#lib/query/image-generation.ts';
	import OptionField from '#lib/components/media-generation/option-field.svelte';
	import {
		buildRequest,
		imageMode,
		keepValues,
		modeFields,
		usableModels,
		type OptionValues
	} from '#lib/media-generation/form.ts';
	import {
		mediaGenerationConnectionQuery,
		mediaGenerationModelsQuery
	} from '#lib/query/media-generation.ts';
	import { prepareImageAIRequest, applyImageAIResult } from '../ai-images';
	import { useImageEditor } from '../editor.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		open = $bindable(false),
		operation = $bindable(),
		config,
		guestMode = false,
		onSaveToOpenPost
	}: {
		open?: boolean;
		operation: ImageGenerationRequest['operation'];
		config: CreateQueryResult<ImageGenerationConfig, unknown>;
		guestMode?: boolean;
		onSaveToOpenPost?: () => Promise<void>;
	} = $props();
	const editor = useImageEditor();
	let prompt = $state('');
	/** A built-in model by ID, or a model of the workspace key as `workspace:<id>`. */
	let chosenModel = $state('gpt-image-2.5-flare');
	let options = $state.raw<OptionValues>({});
	let quality = $state<ImageGenerationRequest['quality']>('high');
	let size = $state<ImageGenerationRequest['size']>('square_hd');
	let background = $state<ImageGenerationRequest['background']>('auto');
	let connecting = $state(false);
	let busy = $state(false);
	let error = $state('');
	let notice = $state('');
	let selectedID = $state('');
	let showOriginal = $state(false);
	let appliedID = $state('');
	let pendingRequest: { request: ImageGenerationRequest; key: string; actorId: string } | null =
		$state(null);
	const actorId = $derived($auth.user?.id ?? '');
	const selectedLayer = $derived(
		editor.selectedLayers.length === 1 ? editor.selectedLayers[0] : undefined
	);
	const canEditImage = $derived(
		Boolean(selectedLayer?.image && !editor.isLayerLocked(selectedLayer.id))
	);
	const hasSelection = $derived(Boolean(editor.pixelSelection?.data.some(Boolean)));
	const history = createQuery(() => ({
		...imageGenerationHistoryQuery(editor.workspaceID, actorId, editor.id),
		enabled: open && Boolean(editor.workspaceID && actorId),
		refetchInterval: (query) =>
			query.state.data?.some((run) => !['completed', 'failed', 'unknown'].includes(run.state))
				? 3000
				: query.state.data?.some((run) => run.billing_state === 'pending')
					? 15000
					: false
	}));
	const runs = $derived(history.data ?? []);
	const connection = createQuery(() => ({
		...mediaGenerationConnectionQuery(editor.workspaceID),
		enabled: open && !guestMode && Boolean(editor.workspaceID)
	}));
	const connected = $derived(connection.data?.configured ?? false);
	const provider = $derived(mediaGenerationProvider(connection.data));
	const catalog = createQuery(() => ({
		...mediaGenerationModelsQuery(editor.workspaceID),
		enabled: open && connected
	}));
	const builtIn = $derived(config.data?.available ? (config.data.models ?? []) : []);
	const workspaceModels = $derived.by(() => {
		// Filling a selection needs a mask, which only the built-in models take.
		const task = operation;
		if (task === 'fill') return [];
		return usableModels(catalog.data ?? [], 'image').flatMap((item) => {
			const mode = imageMode(item, task);
			return mode ? [{ id: `workspace:${item.id}`, model: item, mode }] : [];
		});
	});
	const workspaceModel = $derived(
		workspaceModels.find((item) => item.id === chosenModel) ??
			(builtIn.length === 0 ? workspaceModels[0] : undefined)
	);
	const model = $derived(
		workspaceModel?.id ??
			builtIn.find((item) => item.id === chosenModel)?.id ??
			builtIn[0]?.id ??
			''
	);
	const modelOptions = $derived([
		...builtIn.map((item) => ({ value: item.id, label: item.name })),
		...workspaceModels.map((item) => ({
			value: item.id,
			label: item.model.name,
			group: provider?.name
		}))
	]);
	const available = $derived(builtIn.length > 0 || connected);
	const workspaceFields = $derived.by(() => {
		if (!workspaceModel) return [];
		const fields = modeFields(workspaceModel.mode);
		return [...fields.main, ...fields.more];
	});
	const selected = $derived(runs.find((run) => run.id === selectedID) ?? runs[0]);
	const seenResult = $derived(
		open && selected && ['completed', 'failed', 'unknown'].includes(selected.state)
			? selected.id
			: ''
	);
	$effect(() => {
		// The result is in front of them, so its notice has nothing left to say.
		if (seenResult && !document.hidden)
			void notificationInbox.readAIWork(editor.workspaceID, seenResult);
	});
	const generating = $derived(
		runs.some((run) => !['completed', 'failed', 'unknown'].includes(run.state))
	);
	const targetReady = $derived(
		operation === 'generate' || (operation === 'edit' ? canEditImage : hasSelection)
	);
	const previewID = $derived(showOriginal ? selected?.source_media_id : selected?.result_media_id);
	const qualityOptions = $derived<
		Array<{ value: ImageGenerationRequest['quality']; label: string }>
	>([
		{ value: 'low', label: m.image_ai_quality_low() },
		{ value: 'medium', label: m.image_ai_quality_medium() },
		{ value: 'high', label: m.common_high() },
		{ value: 'xhigh', label: m.image_ai_quality_xhigh() },
		{ value: 'max', label: m.image_ai_quality_max() }
	]);
	const sizeOptions = $derived<Array<{ value: ImageGenerationRequest['size']; label: string }>>([
		{ value: 'square_hd', label: m.common_square_1_1() },
		{ value: 'portrait_4_3', label: m.image_ai_portrait() },
		{ value: 'landscape_4_3', label: m.image_ai_landscape() },
		{ value: 'portrait_16_9', label: m.image_ai_tall() },
		{ value: 'landscape_16_9', label: m.image_ai_wide() }
	]);
	const backgroundOptions = $derived<
		Array<{ value: ImageGenerationRequest['background']; label: string }>
	>([
		{ value: 'auto', label: m.image_ai_automatic() },
		{ value: 'opaque', label: m.image_ai_opaque() },
		{ value: 'transparent', label: m.common_transparent() }
	]);

	function stateLabel(run: ImageGenerationRun) {
		if (run.state === 'completed') return m.image_ai_ready();
		if (run.state === 'failed') return m.image_ai_status_failed();
		if (run.state === 'unknown') return m.image_ai_unknown();
		if (run.state === 'saving') return m.image_ai_saving();
		return run.state === 'generating' ? m.image_ai_generating() : m.common_queued();
	}
	function costLabel(run: ImageGenerationRun) {
		if (run.cost_microusd !== null)
			return new Intl.NumberFormat(undefined, {
				style: 'currency',
				currency: 'USD',
				minimumFractionDigits: 2,
				maximumFractionDigits: 4
			}).format(run.cost_microusd / 1_000_000);
		return run.billing_state === 'pending' ? m.image_ai_cost_pending() : m.image_ai_cost_unknown();
	}
	function chooseModel(next: string) {
		chosenModel = next;
		const target = workspaceModels.find((item) => item.id === next);
		if (target) options = keepValues(target.mode, options);
	}
	function workspaceSettings(target: (typeof workspaceModels)[number]) {
		const request = buildRequest(
			editor.workspaceID,
			target.model.id,
			target.mode,
			prompt,
			{},
			options
		);
		return {
			provider: provider?.id,
			model: request.model,
			mode: request.mode,
			options: request.options
		};
	}
	async function submit() {
		if (busy) return;
		busy = true;
		error = '';
		notice = '';
		const workspaceId = editor.workspaceID,
			projectId = editor.id,
			userId = actorId;
		try {
			if (!pendingRequest) {
				const request = await prepareImageAIRequest(editor, {
					operation,
					prompt,
					...(workspaceModel ? workspaceSettings(workspaceModel) : { model }),
					quality,
					size,
					background
				});
				if (editor.id !== projectId || editor.workspaceID !== workspaceId || actorId !== userId)
					return;
				pendingRequest = { request, key: crypto.randomUUID(), actorId: userId };
			}
			if (
				pendingRequest.request.workspace_id !== workspaceId ||
				pendingRequest.request.project_id !== projectId ||
				pendingRequest.actorId !== userId
			)
				throw new Error(m.image_ai_stale());
			const result = await createImageGeneration(
				pendingRequest.request,
				userId,
				pendingRequest.key
			);
			if (editor.id !== projectId || editor.workspaceID !== workspaceId || actorId !== userId)
				return;
			pendingRequest = null;
			selectedID = result.id;
			showOriginal = false;
			appliedID = '';
		} catch (cause) {
			if (
				cause instanceof OpenPostQueryError &&
				cause.status &&
				[400, 401, 403, 404, 409, 413, 422].includes(cause.status)
			)
				pendingRequest = null;
			error = toUserMessage(cause, m.image_ai_failed());
		} finally {
			busy = false;
		}
	}
	async function apply(asNewLayer = false) {
		if (!selected?.result_media_id || busy) return;
		const result = selected,
			userId = actorId;
		busy = true;
		error = '';
		notice = '';
		try {
			const metadata = await queryMediaMetadata(editor.workspaceID, [result.result_media_id], {
				force: true
			});
			const media = metadata.media.find((item) => item.id === result.result_media_id);
			if (!media?.width || !media.height || actorId !== userId)
				throw new Error(m.image_ai_missing_result());
			await applyImageAIResult(
				editor,
				result,
				{ id: media.id, width: media.width, height: media.height },
				asNewLayer
			);
			appliedID = result.id;
			notice = m.image_ai_applied();
		} catch (cause) {
			error = toUserMessage(cause, m.image_ai_failed());
		} finally {
			busy = false;
		}
	}
</script>

<Sheet.Root bind:open>
	{#if open}
		<Sheet.Portal>
			<DialogPrimitive.Content
				trapFocus={false}
				preventScroll={false}
				onInteractOutside={(event) => event.preventDefault()}
			>
				{#snippet child({ props })}
					<div
						{...props}
						aria-modal="false"
						aria-describedby={undefined}
						class="fixed inset-x-0 bottom-0 z-40 flex h-[50dvh] flex-col border-t border-border bg-background text-foreground outline-none lg:start-auto lg:top-12 lg:h-auto lg:w-80 lg:border-s lg:border-t-0"
						onkeydown={(event) => {
							if (event.key !== 'Escape') event.stopPropagation();
						}}
					>
						<div
							class="flex shrink-0 items-center justify-between border-b border-border px-4 py-2"
						>
							<Sheet.Title class="text-sm font-medium">{m.image_ai_title()}</Sheet.Title>
							<Sheet.Close
								>{#snippet child({ props })}<Button
										{...props}
										variant="ghost"
										size="icon-sm"
										class="[@media(pointer:coarse)]:size-11"
										aria-label={m.common_close()}><ThemeIcon role="close" /></Button
									>{/snippet}</Sheet.Close
							>
						</div>
						<div
							class="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
						>
							{#if guestMode}<p class="text-sm text-muted-foreground">
									{m.image_ai_requires_cloud()}
								</p>
								<Button class="w-full" onclick={onSaveToOpenPost}
									>{m.common_save_to_openpost()}</Button
								>
							{:else if config.isPending || (!available && connection.isLoading)}<p
									role="status"
									class="text-sm text-muted-foreground"
								>
									{m.common_loading()}
								</p>
							{:else if config.error}<InlineNotice tone="error" message={m.image_ai_failed()}
									><Button variant="outline" size="sm" onclick={() => config.refetch()}
										>{m.common_retry()}</Button
									></InlineNotice
								>
							{:else if !available && connection.error}<InlineNotice
									tone="error"
									message={m.image_ai_failed()}
									><Button variant="outline" size="sm" onclick={() => connection.refetch()}
										>{m.common_retry()}</Button
									></InlineNotice
								>
							{:else if !available}
								{#if connection.data?.can_manage}
									<EmptyState
										themeIconRole="sparkles"
										title={m.generation_connect_title()}
										description={m.generation_connect_body({ provider: provider?.name ?? '' })}
										actionLabel={m.generation_key_add()}
										onAction={() => (connecting = true)}
										size="sm"
										headingLevel={3}
									/>
								{:else}<InlineNotice message={m.image_ai_unconfigured()} />{/if}
							{:else}
								{#if catalog.error}<InlineNotice tone="error" message={m.generation_load_failed()}
										><Button variant="outline" size="sm" onclick={() => catalog.refetch()}
											>{m.common_retry()}</Button
										></InlineNotice
									>{/if}
								<form
									class="space-y-3"
									onsubmit={(event) => {
										event.preventDefault();
										void submit();
									}}
								>
									<AppSelect
										size="sm"
										value={operation}
										ariaLabel={m.image_ai_action()}
										options={[
											{ value: 'generate', label: m.image_ai_generate() },
											{ value: 'edit', label: m.image_ai_edit() },
											{ value: 'fill', label: m.image_ai_fill() }
										]}
										onValueChange={(value) => {
											if (value === 'generate' || value === 'edit' || value === 'fill')
												operation = value;
										}}
									/>
									{#if operation === 'edit' && selectedLayer?.image}<div
											class="flex items-center gap-3"
										>
											<img
												src={getAuthenticatedMediaURL(`/media/${selectedLayer.image.media_id}`)}
												alt=""
												class="size-12 rounded object-contain"
											/><span class="min-w-0 truncate text-sm">{selectedLayer.name}</span>
										</div>{/if}
									{#if operation === 'fill' && builtIn.length === 0}<p
											class="text-sm text-muted-foreground"
										>
											{m.image_ai_fill_unavailable()}
										</p>{:else if !targetReady}<p class="text-sm text-muted-foreground">
											{operation === 'edit' ? m.image_ai_select_layer() : m.image_ai_select_area()}
										</p>{/if}
									<label class="grid gap-1.5 text-xs font-medium"
										><span
											>{operation === 'generate'
												? m.image_ai_prompt()
												: m.image_ai_edit_prompt()}</span
										><Textarea
											size="sm"
											bind:value={prompt}
											rows={3}
											maxlength={8000}
											placeholder={operation === 'generate'
												? m.image_ai_prompt_example()
												: m.image_ai_edit_example()}
											disabled={busy}
										/></label
									>
									<details class="group">
										<summary
											class="cursor-pointer py-2 text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:py-3"
											>{modelOptions.find((item) => item.value === model)?.label}{workspaceModel
												? ''
												: ` · ${qualityOptions.find((item) => item.value === quality)?.label}`}</summary
										>
										<div class="grid gap-3 py-2">
											<label class="grid gap-1 text-xs"
												><span>{m.image_ai_model()}</span><AppSelect
													size="sm"
													value={model}
													ariaLabel={m.image_ai_model()}
													options={modelOptions}
													onValueChange={chooseModel}
												/></label
											>
											{#if workspaceModel}
												{#each workspaceFields as option (option.name)}
													<OptionField
														{option}
														compact
														value={options[option.name]}
														onchange={(value) => {
															const { [option.name]: _previous, ...rest } = options;
															options =
																value === undefined ? rest : { ...rest, [option.name]: value };
														}}
													/>
												{/each}
											{:else}
												<label class="grid gap-1 text-xs"
													><span>{m.common_quality()}</span><AppSelect
														size="sm"
														value={quality}
														ariaLabel={m.common_quality()}
														options={qualityOptions}
														onValueChange={(value) =>
															(quality =
																qualityOptions.find((item) => item.value === value)?.value ??
																'high')}
													/></label
												>
												{#if operation === 'generate'}<label class="grid gap-1 text-xs"
														><span>{m.image_ai_shape()}</span><AppSelect
															size="sm"
															value={size}
															ariaLabel={m.image_ai_shape()}
															options={sizeOptions}
															onValueChange={(value) =>
																(size =
																	sizeOptions.find((item) => item.value === value)?.value ??
																	'square_hd')}
														/></label
													>{/if}
												<label class="grid gap-1 text-xs"
													><span>{m.common_background()}</span><AppSelect
														size="sm"
														value={background}
														ariaLabel={m.common_background()}
														options={backgroundOptions}
														onValueChange={(value) =>
															(background =
																backgroundOptions.find((item) => item.value === value)?.value ??
																'auto')}
													/></label
												>
											{/if}
										</div>
									</details>
									<Button
										type="submit"
										class="w-full [@media(pointer:coarse)]:min-h-11"
										disabled={busy ||
											Boolean(pendingRequest) ||
											generating ||
											!targetReady ||
											!model ||
											!prompt.trim()}
										>{busy
											? m.common_preparing_image()
											: generating
												? m.image_ai_generating()
												: operation === 'generate'
													? m.image_ai_generate()
													: operation === 'edit'
														? m.image_ai_edit()
														: m.image_ai_fill()}</Button
									>
									<p class="text-xs text-muted-foreground">{m.image_ai_disclosure()}</p>
								</form>
							{/if}
							{#if error}<InlineNotice
									tone="error"
									message={error}
									onDismiss={() => (error = '')}
								/>{/if}
							{#if pendingRequest}<Button variant="outline" disabled={busy} onclick={() => submit()}
									>{m.image_ai_retry_submission()}</Button
								>{/if}
							{#if notice}<p role="status" class="text-sm">{notice}</p>{/if}
							{#if history.error}<InlineNotice tone="error" message={m.image_ai_history_failed()}
									><Button variant="outline" size="sm" onclick={() => history.refetch()}
										>{m.common_retry()}</Button
									></InlineNotice
								>{/if}
							{#if selected}
								<section
									class="space-y-3 border-t border-border pt-4"
									aria-label={m.image_ai_result()}
								>
									<div class="flex items-center justify-between gap-3 text-xs">
										<span role="status">{stateLabel(selected)}</span><span
											class="text-muted-foreground">{costLabel(selected)}</span
										>
									</div>
									{#if selected.error_message}<InlineNotice
											tone={selected.state === 'saving' ? 'info' : 'warning'}
											message={selected.error_message}
										/>{/if}
									{#if previewID}<img
											src={getAuthenticatedMediaURL(`/media/${previewID}`)}
											alt={showOriginal ? m.image_ai_original() : selected.prompt}
											class="max-h-64 w-full rounded object-contain"
										/>{/if}
									{#if selected.result_media_id}
										{#if selected.source_media_id}<Button
												variant="ghost"
												size="sm"
												class="w-full"
												aria-pressed={showOriginal}
												onclick={() => (showOriginal = !showOriginal)}
												>{showOriginal
													? m.image_ai_show_result()
													: m.image_ai_show_original()}</Button
											>{/if}
										<Button
											class="w-full [@media(pointer:coarse)]:min-h-11"
											disabled={busy || appliedID === selected.id}
											onclick={() => apply()}
											>{appliedID === selected.id
												? m.image_ai_added()
												: selected.operation === 'edit'
													? m.image_ai_apply_edit()
													: selected.operation === 'fill'
														? m.image_ai_apply_fill()
														: m.image_ai_add_layer()}</Button
										>
										{#if selected.operation === 'edit'}<Button
												variant="outline"
												class="w-full"
												disabled={busy}
												onclick={() => apply(true)}>{m.image_ai_add_layer()}</Button
											>{/if}
									{/if}
								</section>
							{/if}
							{#if runs.length > 1}<section class="space-y-2 border-t border-border pt-4">
									<h3 class="text-xs font-medium">{m.image_ai_recent()}</h3>
									<div class="grid grid-cols-3 gap-2">
										{#each runs as run (run.id)}<Tip label={run.prompt}
												>{#snippet trigger(props)}<button
														{...props}
														type="button"
														class="min-w-0 rounded border border-border p-1 text-start text-xs focus-visible:outline-2 focus-visible:outline-ring {selected?.id ===
														run.id
															? 'bg-navigation-active text-navigation-active-foreground'
															: 'hover:bg-muted'}"
														aria-pressed={selected?.id === run.id}
														onclick={() => {
															selectedID = run.id;
															showOriginal = false;
															notice = '';
															error = '';
														}}
														>{#if run.result_media_id}<img
																src={getAuthenticatedMediaURL(`/media/${run.result_media_id}`)}
																alt=""
																class="aspect-square w-full rounded object-cover"
																loading="lazy"
															/>{:else}<span
																class="flex aspect-square items-center justify-center p-1 text-center"
																>{stateLabel(run)}</span
															>{/if}<span class="mt-1 block truncate">{run.prompt}</span></button
													>{/snippet}</Tip
											>{/each}
									</div>
								</section>{/if}
						</div>
					</div>
				{/snippet}
			</DialogPrimitive.Content>
		</Sheet.Portal>
	{/if}
</Sheet.Root>

{#if connection.data}
	<ConnectDialog
		bind:open={connecting}
		workspaceId={editor.workspaceID}
		connection={connection.data}
	/>
{/if}
