<!--
	Find clips: ask for short clips in a transcribed media item, review and adjust
	each candidate against its words, then turn the chosen ones into sequences
	or projects.
-->
<script lang="ts">
	import AiAllowanceHint from '#lib/components/ai-allowance-hint.svelte';
	import { onMount, onDestroy } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import {
		Disclosure as EditorDisclosure,
		HintButton
	} from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		createFindClipsReview,
		type FindClipsContext,
		type FindClipsResult
	} from '../repurpose/find-clips-review.svelte';

	let {
		context,
		onopen
	}: {
		context: FindClipsContext;
		onopen: (result: FindClipsResult) => void;
	} = $props();
	const review = createFindClipsReview(() => context);
	let topic = $state('');
	let activeId = $state('');
	let player = $state<HTMLMediaElement>();
	let sourceTime = $state(0);
	const active = $derived(
		review.candidates.find((candidate) => candidate.id === activeId) ?? review.candidates[0]
	);
	const words = $derived(review.snapshot?.words ?? []);
	const pendingCount = $derived(
		review.candidates.filter(
			(candidate) =>
				candidate.selected && !review.created.some((item) => item.candidateId === candidate.id)
		).length
	);
	const locked = $derived(review.busy || review.creating);
	const mediaMissing = $derived(!context.source.file);
	const activeCreated = $derived(review.created.some((item) => item.candidateId === active?.id));
	const previewUrl = $derived(context.source.file ? URL.createObjectURL(context.source.file) : '');

	$effect(() => {
		const url = previewUrl;
		return () => {
			if (url) URL.revokeObjectURL(url);
		};
	});

	onMount(() => {
		void review.restore();
	});
	$effect(() => {
		review.checkSource();
	});
	onDestroy(() => review.dispose());

	function seek(time: number): void {
		if (!player) return;
		player.currentTime = time;
	}

	function keepInClip(): void {
		if (!player || !active) return;
		sourceTime = player.currentTime;
		if (player.currentTime < active.start - 0.05) player.currentTime = active.start;
		if (player.currentTime >= active.end) {
			player.pause();
			player.currentTime = active.start;
		}
	}

	function time(value: number): string {
		return `${Math.floor(value / 60)}:${(value % 60).toFixed(1).padStart(4, '0')}`;
	}

	/** Seconds from "75", "1:15" or "1:15.5". */
	function parseTime(text: string): number {
		const parts = text.trim().split(':').map(Number);
		if (parts.some((part) => !Number.isFinite(part))) return Number.NaN;
		return parts.reduce((total, part) => total * 60 + part, 0);
	}
</script>

<div class="flex min-h-0 flex-1 flex-col gap-4">
	{#if mediaMissing}
		<p role="status" class="text-sm text-[var(--video-editor-muted)]">
			{m.repurpose_source_missing()}
		</p>
	{/if}
	<div class="flex flex-wrap items-center gap-2">
		<Button disabled={locked || mediaMissing} onclick={() => review.find(topic)}
			>{review.result ? m.repurpose_find_again() : m.repurpose_find()}</Button
		>
		{#if !review.result && !review.busy && !review.error}
			<HintButton label={m.repurpose_ready_hint()} hint={m.repurpose_ready_hint()} />
		{/if}
		{#if review.busy}
			<span class="text-sm text-[var(--video-editor-muted)]" role="status"
				>{m.repurpose_finding()}</span
			>
			<Button variant="outline" onclick={() => review.cancel()}>{m.common_cancel()}</Button>
		{/if}
	</div>
	<AiAllowanceHint clips />
	<EditorDisclosure label={m.repurpose_focus()} class="min-w-0 border-b-0">
		<div class="pt-2">
			<Label for="find-clips-topic">{m.repurpose_topic()}</Label>
			<Input
				id="find-clips-topic"
				bind:value={topic}
				maxlength={500}
				disabled={locked}
				placeholder={m.repurpose_topic_placeholder()}
			/>
		</div>
	</EditorDisclosure>
	{#if review.stale}
		<p role="status" class="text-sm text-[var(--video-editor-muted)]">{m.repurpose_stale()}</p>
	{/if}
	{#if review.error}<p role="alert" class="text-sm text-destructive">{review.error}</p>{/if}
	{#if review.result?.state === 'failed' || review.result?.state === 'cancelled'}
		<Button variant="outline" disabled={locked || mediaMissing} onclick={() => review.retry()}
			>{m.common_retry()}</Button
		>
	{/if}
	{#if review.result?.state === 'cancelled'}
		<p role="status" class="text-sm text-[var(--video-editor-muted)]">{m.repurpose_cancelled()}</p>
	{/if}
	{#if review.result?.state === 'ready' && !review.candidates.length}
		<p role="status" class="text-sm">{m.repurpose_empty()}</p>
	{/if}
	{#if active}
		<div class="space-y-3">
			{#if previewUrl}
				<div
					class="overflow-hidden rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-canvas)]"
				>
					{#if context.source.hasVideo}
						<!-- svelte-ignore a11y_media_has_caption The transcript below carries the spoken words. -->
						<video
							bind:this={player}
							src={`${previewUrl}#t=${active.start},${active.end}`}
							controls
							playsinline
							preload="metadata"
							class="max-h-[30vh] w-full"
							aria-label={m.repurpose_preview_label({ title: active.title })}
							ontimeupdate={keepInClip}
						></video>
					{:else}
						<audio
							bind:this={player}
							src={`${previewUrl}#t=${active.start},${active.end}`}
							controls
							class="w-full"
							aria-label={m.repurpose_preview_label({ title: active.title })}
							ontimeupdate={keepInClip}
						></audio>
					{/if}
				</div>
			{/if}
			<p class="text-xs text-[var(--video-editor-muted)] tabular-nums">
				{time(active.start)} → {time(active.end)}
			</p>
			<div class="grid grid-cols-2 gap-3">
				<label class="min-w-0 space-y-1 text-xs">
					<span>{m.common_start()}</span>
					<Input
						size="sm"
						class="tabular-nums"
						value={time(active.start)}
						aria-label={m.common_start()}
						disabled={locked || activeCreated}
						onchange={(event) =>
							review.adjustTime(active.id, 'first_word', parseTime(event.currentTarget.value))}
					/>
					<span class="block truncate text-[var(--video-editor-muted)]"
						>{words[active.first_word]?.text}</span
					>
				</label>
				<label class="min-w-0 space-y-1 text-xs">
					<span>{m.common_end()}</span>
					<Input
						size="sm"
						class="tabular-nums"
						value={time(active.end)}
						aria-label={m.common_end()}
						disabled={locked || activeCreated}
						onchange={(event) =>
							review.adjustTime(active.id, 'last_word', parseTime(event.currentTarget.value))}
					/>
					<span class="block truncate text-[var(--video-editor-muted)]"
						>{words[active.last_word]?.text}</span
					>
				</label>
			</div>
			<div
				class="max-h-40 overflow-y-auto rounded-md border border-[var(--video-editor-border)] p-2 leading-loose"
				role="group"
				aria-label={m.repurpose_context()}
			>
				{#each words.slice(Math.max(0, active.first_word - 8), active.last_word + 9) as word, offset (offset)}
					{@const index = Math.max(0, active.first_word - 8) + offset}
					<button
						type="button"
						disabled={index < active.first_word || index > active.last_word}
						class={[
							'rounded px-1 py-1 text-sm focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-text [@media(pointer:coarse)]:min-h-11',
							(index < active.first_word || index > active.last_word) &&
								'text-[var(--video-editor-muted)]',
							index >= active.first_word &&
								index <= active.last_word &&
								'bg-[var(--video-editor-accent-faint)]',
							sourceTime >= word.start && sourceTime < word.end && 'underline'
						]}
						onclick={() => seek(word.start)}>{word.text.trim()}</button
					>
				{/each}
			</div>
		</div>
		<div class="space-y-2">
			{#each review.candidates as candidate (candidate.id)}
				{@const output = review.created.find((item) => item.candidateId === candidate.id)}
				<div
					class={[
						'space-y-1.5 rounded-md border p-3',
						candidate.id === active.id
							? 'border-[var(--video-editor-focus-border)]'
							: 'border-[var(--video-editor-border)]'
					]}
				>
					<div class="flex items-start gap-2">
						<Checkbox
							class="mt-1 [@media(pointer:coarse)]:after:-inset-3.5"
							checked={candidate.selected}
							disabled={locked || Boolean(output)}
							onCheckedChange={(value) => review.select(candidate.id, value === true)}
							aria-label={m.repurpose_include({ title: candidate.title })}
						/>
						<button
							type="button"
							class="min-w-0 flex-1 text-start text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
							aria-pressed={candidate.id === active.id}
							onclick={() => (activeId = candidate.id)}>{candidate.title}</button
						>
						<span class="shrink-0 text-xs text-[var(--video-editor-muted)] tabular-nums"
							>{Math.round(candidate.end - candidate.start)} s</span
						>
					</div>
					<p class="text-xs text-[var(--video-editor-muted)]">{candidate.rationale}</p>
					{#if candidate.context_warning}<p class="text-xs">{candidate.context_warning}</p>{/if}
					{#if output}
						<Button size="sm" variant="ghost" class="h-7 px-2" onclick={() => onopen(output)}>
							{output.kind === 'sequence'
								? m.video_editor_sequence_open()
								: m.repurpose_open_project()}
						</Button>
					{/if}
				</div>
			{/each}
			<div class="flex items-center gap-1">
				<Button
					class="min-w-0 flex-1"
					disabled={locked || mediaMissing || !pendingCount}
					onclick={() => review.createSelected()}
					>{review.creating
						? m.repurpose_creating()
						: m.repurpose_create({ count: pendingCount })}</Button
				>
			</div>
			{#if review.creating && review.creationProgress}
				<div role="status" class="flex items-center gap-2 text-xs">
					<span>{review.creationProgress.completed}/{review.creationProgress.total}</span>
					<progress
						max="1"
						value={review.creationProgress.fraction}
						aria-label={m.repurpose_creating()}
						class="min-w-0 flex-1"
					></progress>
				</div>
			{/if}
			{#if review.created.length}
				<p role="status" class="text-sm">{m.repurpose_created({ count: review.created.length })}</p>
			{/if}
		</div>
	{/if}
</div>
