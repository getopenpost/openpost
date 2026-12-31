<!--
	Makes videos, images and audio with the workspace key. The form comes from
	the provider's model list, so a new model or setting shows up by itself.
-->
<script module lang="ts">
	/**
	 * Requests of an account whose answer was lost. They keep their key when the panel closes, so
	 * trying again never pays twice. Only the newest attempt may drop the key, since an earlier one
	 * can still be answered after another panel lost its own answer.
	 */
	const unanswered = new Map<string, { key: string }>();
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		mediaGenerationProvider,
		mediaQueryKeys,
		OpenPostQueryError,
		type MediaGenerationRun
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Label } from '@openpost/ui/components/label';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import AppSelect from '#lib/components/app-select.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import {
		acceptedKinds,
		buildRequest,
		formatMicrousd,
		isActive,
		isComplete,
		keepFiles,
		keepValues,
		modeFields,
		runValues,
		usableModels,
		type GenerationKind,
		type InputFiles,
		type OptionValues
	} from '#lib/media-generation/form.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { readFinishedNotice } from '#lib/post-builder/finished-work.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		createMediaGeneration,
		estimateMediaGeneration,
		mediaGenerationConnectionQuery,
		mediaGenerationModelsQuery,
		mediaGenerationRunsQuery
	} from '#lib/query/media-generation.ts';
	import { auth } from '#lib/stores/auth.ts';
	import ConnectDialog from './connect-dialog.svelte';
	import InputField from './input-files.svelte';
	import OptionField from './option-field.svelte';
	import RunCard from './run-card.svelte';

	const PRICE_DELAY_MS = 500;
	const POLL_MS = 4000;

	let {
		workspaceId,
		accept = ['video/*', 'image/*', 'audio/*'],
		compact = false,
		useLabel,
		captureFrame,
		onuse
	}: {
		workspaceId: string;
		accept?: readonly string[];
		/** One narrow column with editor-sized fields. */
		compact?: boolean;
		useLabel?: string;
		captureFrame?: () => Promise<string>;
		/** Takes finished files. Without it they are only saved in Media. */
		onuse?: (mediaIds: string[]) => void | Promise<void>;
	} = $props();

	const id = $props.id();
	const actorId = $derived($auth.user?.id ?? '');
	const connection = createQuery(() => mediaGenerationConnectionQuery(workspaceId));
	const connected = $derived(connection.data?.configured ?? false);
	const provider = $derived(mediaGenerationProvider(connection.data)?.name ?? '');
	const catalog = createQuery(() => ({
		...mediaGenerationModelsQuery(workspaceId),
		enabled: connected
	}));
	const history = createQuery(() => ({
		...mediaGenerationRunsQuery(workspaceId, actorId),
		enabled: connected && Boolean(actorId),
		refetchInterval: (query) => (query.state.data?.some(isActive) ? POLL_MS : false)
	}));

	let connecting = $state(false);
	let chosenKind = $state<GenerationKind>();
	let chosenModel = $state('');
	let chosenMode = $state('');
	let prompt = $state('');
	let files = $state.raw<InputFiles>({});
	let values = $state.raw<OptionValues>({});
	let more = $state(false);
	let starting = $state(false);
	let using = $state(false);
	let error = $state('');
	let price = $state<number>();
	let pricing = $state(false);
	let priceError = $state('');

	const kinds = $derived(
		acceptedKinds(accept).filter((kind) => usableModels(catalog.data ?? [], kind).length > 0)
	);
	const kind = $derived(chosenKind && kinds.includes(chosenKind) ? chosenKind : kinds[0]);
	const models = $derived(kind ? usableModels(catalog.data ?? [], kind) : []);
	const runs = $derived(
		(history.data ?? []).filter((run) => acceptedKinds(accept).some((item) => item === run.type))
	);
	const lastModel = $derived(runs.find((run) => run.type === kind)?.model);
	const model = $derived(
		models.find((item) => item.id === chosenModel) ??
			models.find((item) => item.id === lastModel) ??
			models[0]
	);
	const mode = $derived(model?.modes.find((item) => item.id === chosenMode) ?? model?.modes[0]);
	const fields = $derived(mode ? modeFields(mode) : undefined);
	const complete = $derived(mode ? isComplete(mode, prompt, files, values) : false);
	const request = $derived(
		model && mode && complete
			? buildRequest(workspaceId, model.id, mode, prompt, files, values)
			: undefined
	);
	const requestBody = $derived(request ? JSON.stringify(request) : '');
	const kindLabels = {
		video: m.common_video,
		image: m.common_image,
		audio: m.common_audio
	} satisfies Record<GenerationKind, () => string>;
	const size = $derived(compact ? 'xs' : 'default');

	// Ask for the price once typing pauses. A newer request drops the older answer.
	$effect(() => {
		const body = requestBody;
		price = undefined;
		priceError = '';
		pricing = Boolean(body);
		if (!body) return;
		const controller = new AbortController();
		const timer = setTimeout(async () => {
			try {
				price = await estimateMediaGeneration(JSON.parse(body), controller.signal);
			} catch (cause) {
				if (controller.signal.aborted) return;
				priceError = toUserMessage(cause, m.generation_price_failed());
			} finally {
				if (!controller.signal.aborted) pricing = false;
			}
		}, PRICE_DELAY_MS);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	// Finished files belong in every open media list, and their notice has nothing left to say.
	let seen: Set<string> | undefined;
	$effect(() => {
		const finished = (history.data ?? []).filter((run) => !isActive(run));
		if (!history.data) return;
		untrack(() => {
			const fresh = seen ? finished.filter((run) => !seen?.has(run.id)) : [];
			seen = new Set(finished.map((run) => run.id));
			if (fresh.length === 0) return;
			void queryClient.invalidateQueries({ queryKey: mediaQueryKeys.lists(workspaceId) });
			if (document.hidden) return;
			for (const run of fresh) readFinishedNotice(workspaceId, run);
		});
	});

	function changeModel(next: string) {
		chosenModel = next;
		const target = models.find((item) => item.id === next);
		const nextMode = target?.modes.find((item) => item.id === mode?.id) ?? target?.modes[0];
		if (nextMode) changeMode(nextMode.id, target);
	}

	function changeMode(next: string, target = model) {
		chosenMode = next;
		const nextMode = target?.modes.find((item) => item.id === next);
		if (!nextMode) return;
		values = keepValues(nextMode, values);
		files = keepFiles(nextMode, files);
	}

	function setValue(name: string, value: OptionValues[string] | undefined) {
		const { [name]: _previous, ...rest } = values;
		values = value === undefined ? rest : { ...rest, [name]: value };
	}

	function reuse(run: MediaGenerationRun) {
		const target = (catalog.data ?? []).find((item) => item.id === run.model);
		const targetMode = target?.modes.find((item) => item.id === run.mode);
		prompt = run.prompt;
		if (!target || !targetMode) return;
		chosenKind = acceptedKinds(accept).find((item) => item === target.type);
		chosenModel = target.id;
		chosenMode = targetMode.id;
		const saved = runValues(run);
		values = keepValues(targetMode, saved.values);
		files = keepFiles(targetMode, saved.files);
	}

	async function generate() {
		if (!request || starting) return;
		const asked = `${actorId} ${requestBody}`;
		const attempt = { key: unanswered.get(asked)?.key ?? crypto.randomUUID() };
		unanswered.set(asked, attempt);
		starting = true;
		error = '';
		try {
			await createMediaGeneration(request, actorId, attempt.key);
			if (unanswered.get(asked) === attempt) unanswered.delete(asked);
		} catch (cause) {
			if (isAbortError(cause)) return;
			// Without an answer it may have started, and then it is in the list. A refusal
			// keeps the key too, because an earlier attempt may still be unanswered.
			if (!(cause instanceof OpenPostQueryError) || (cause.status ?? 500) >= 500)
				void history.refetch();
			error = toUserMessage(cause, m.generation_start_failed());
		} finally {
			starting = false;
		}
	}

	async function use(mediaIds: string[]) {
		if (!onuse || using) return;
		using = true;
		error = '';
		try {
			await onuse(mediaIds);
		} catch (cause) {
			if (!isAbortError(cause)) error = toUserMessage(cause, m.media_picker_add_failed());
		} finally {
			using = false;
		}
	}
</script>

{#if connection.isPending || (connected && catalog.isPending)}
	<SectionLoading rows={4} />
{:else if connection.isError || catalog.isError}
	<InlineNotice tone="error" message={m.generation_load_failed()}>
		{#snippet actions()}
			<Button
				variant="outline"
				size="sm"
				onclick={() => void (connection.isError ? connection.refetch() : catalog.refetch())}
				>{m.common_retry()}</Button
			>
		{/snippet}
	</InlineNotice>
{:else if !connected}
	<EmptyState
		themeIconRole="sparkles"
		title={m.generation_connect_title()}
		description={connection.data?.can_manage
			? m.generation_connect_body({ provider })
			: m.generation_ask_admin()}
		actionLabel={connection.data?.can_manage ? m.generation_key_add() : undefined}
		onAction={() => (connecting = true)}
		size={compact ? 'sm' : 'md'}
		headingLevel={3}
	/>
	{#if connection.data}
		<ConnectDialog bind:open={connecting} {workspaceId} connection={connection.data} />
	{/if}
{:else}
	<div
		class={compact ? 'space-y-4' : 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]'}
		data-testid="generate-panel"
	>
		<form
			class={compact ? 'space-y-3' : 'space-y-4'}
			novalidate
			onsubmit={(event) => {
				event.preventDefault();
				void generate();
			}}
		>
			{#if kinds.length > 1 && kind}
				<SegmentedControl
					fill={compact}
					label={m.media_type()}
					value={kind}
					options={kinds.map((value) => ({ value, label: kindLabels[value]() }))}
					onchange={(value) => {
						chosenKind = value;
						changeModel('');
					}}
				/>
			{/if}
			{#if model && mode && fields}
				<div class={['grid gap-3', !compact && 'sm:grid-cols-2']}>
					<div class="min-w-0 space-y-1.5">
						<Label for={`${id}-model`} class={compact ? 'text-xs' : 'text-sm'}
							>{m.image_ai_model()}</Label
						>
						<AppSelect
							id={`${id}-model`}
							{size}
							value={model.id}
							ariaLabel={m.image_ai_model()}
							searchable={models.length > 8}
							options={models.map((item) => ({
								value: item.id,
								label: item.name,
								hint: item.description
							}))}
							onValueChange={changeModel}
						/>
					</div>
					{#if model.modes.length > 1}
						<div class="min-w-0 space-y-1.5">
							<Label for={`${id}-mode`} class={compact ? 'text-xs' : 'text-sm'}
								>{m.video_editor_gpu_param_mode()}</Label
							>
							<AppSelect
								id={`${id}-mode`}
								{size}
								value={mode.id}
								ariaLabel={m.video_editor_gpu_param_mode()}
								options={model.modes.map((item) => ({ value: item.id, label: item.label }))}
								onValueChange={(value) => changeMode(value)}
							/>
						</div>
					{/if}
				</div>
				{#each fields.inputs as input (input.name)}
					<InputField
						{workspaceId}
						{input}
						{compact}
						{captureFrame}
						files={files[input.name] ?? []}
						onchange={(next) => (files = { ...files, [input.name]: next })}
					/>
				{/each}
				<div class="space-y-1.5">
					<Label for={`${id}-prompt`} class={compact ? 'text-xs' : 'text-sm'}
						>{m.generation_prompt()}</Label
					>
					<Textarea
						id={`${id}-prompt`}
						{size}
						rows={compact ? 3 : 4}
						dir="auto"
						bind:value={prompt}
						placeholder={m.generation_prompt_example()}
					/>
				</div>
				{#if fields.main.length > 0}
					<div class={['grid gap-3', compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3']}>
						{#each fields.main as option (option.name)}
							<OptionField
								{option}
								{compact}
								value={values[option.name]}
								onchange={(value) => setValue(option.name, value)}
							/>
						{/each}
					</div>
				{/if}
				{#if fields.more.length > 0}
					<div>
						<Button
							variant="ghost"
							size={compact ? 'xs' : 'sm'}
							class="-ms-2"
							aria-expanded={more}
							aria-controls={`${id}-more`}
							onclick={() => (more = !more)}
						>
							<ThemeIcon
								role="chevron-down"
								class={[
									'transition-transform motion-reduce:transition-none',
									more && '-rotate-180'
								]}
							/>
							{m.generation_more_settings()}
						</Button>
						<div
							id={`${id}-more`}
							hidden={!more}
							class={['mt-2 grid gap-3', compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3']}
						>
							{#each fields.more as option (option.name)}
								<OptionField
									{option}
									{compact}
									value={values[option.name]}
									onchange={(value) => setValue(option.name, value)}
								/>
							{/each}
						</div>
					</div>
				{/if}
				{#if error}
					<InlineNotice
						tone="error"
						size={compact ? 'compact' : 'default'}
						message={error}
						dismissLabel={m.common_dismiss()}
						onDismiss={() => (error = '')}
					/>
				{/if}
				<!-- Sits on the window's own padding, so nothing shows below it while scrolling. -->
				<div
					data-slot="dialog-actions"
					class={[
						'flex flex-wrap items-center gap-x-3 gap-y-2',
						!compact &&
							'sticky -bottom-4 z-1 -mx-1 bg-background px-1 pt-2 pb-4 sm:-bottom-5 sm:pb-5'
					]}
				>
					<Button type="submit" size={compact ? 'sm' : 'default'} disabled={!request || starting}>
						<ThemeIcon role="sparkles" />
						{m.common_generate()}
					</Button>
					<p
						class={['min-w-0 flex-1 text-muted-foreground', compact ? 'text-xs' : 'text-sm']}
						aria-live="polite"
					>
						{#if pricing}
							{m.generation_pricing()}
						{:else if priceError}
							<span class="text-destructive">{priceError}</span>
						{:else if price !== undefined}
							{m.generation_price({ price: formatMicrousd(price, getLocaleTag()) })}
						{/if}
					</p>
				</div>
				<p class="text-xs text-muted-foreground">{m.generation_disclosure({ provider })}</p>
			{/if}
		</form>
		<section
			class={compact ? 'border-t pt-3' : 'border-t pt-4 lg:border-s lg:border-t-0 lg:ps-6 lg:pt-0'}
			aria-label={m.generation_recent()}
		>
			{#if history.isError}
				<InlineNotice tone="error" message={m.generation_history_failed()}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => void history.refetch()}
							>{m.common_retry()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else if runs.length === 0}
				<p class="py-6 text-center text-sm text-muted-foreground">{m.generation_empty()}</p>
			{:else}
				<ul class="space-y-6">
					{#each runs as run (run.id)}
						<li>
							<RunCard
								{run}
								{compact}
								{useLabel}
								busy={using}
								onuse={onuse ? use : undefined}
								onreuse={() => reuse(run)}
							/>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	</div>
{/if}
