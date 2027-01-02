<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';

	interface Props {
		open?: boolean;
		value: string;
		mediaId: string;
		maxLength?: number;
		captioning?: boolean;
		captionFailure?: string | null;
		canEdit?: boolean;
		savedValue?: string | null;
		variant?: 'inline' | 'panel';
		onChange: (value: string) => void;
		onCommit?: () => Promise<boolean>;
		onRetryCaption?: () => void;
		onDone?: () => void;
	}

	let {
		open = true,
		value,
		mediaId,
		maxLength,
		captioning = false,
		captionFailure,
		canEdit = true,
		savedValue = null,
		variant = 'inline',
		onChange,
		onCommit,
		onRetryCaption,
		onDone
	}: Props = $props();

	let saving = $state(false);
	let saved = $state(false);
	const dirty = $derived(value.trim() !== (savedValue ?? ''));
	const fieldId = $derived(`alt-text-${mediaId}`);
	const charCount = $derived(Array.from(value).length);
	const hasMaxLength = $derived(maxLength !== undefined && maxLength > 0);
	const exceedsMaxLength = $derived(
		hasMaxLength && maxLength !== undefined && charCount > maxLength
	);

	/** Opening puts the cursor in the text; closing gives focus back unless it already moved on. */
	function takeFocus(field: HTMLTextAreaElement) {
		const opener = document.activeElement;
		field.focus({ preventScroll: true });
		return () => {
			queueMicrotask(() => {
				if (document.activeElement === document.body && opener instanceof HTMLElement)
					opener.focus({ preventScroll: true });
			});
		};
	}

	async function save(): Promise<void> {
		if (!onCommit || saving) return;
		saving = true;
		try {
			saved = await onCommit();
		} finally {
			saving = false;
		}
	}
</script>

{#if variant === 'inline' && open}
	<div class="absolute inset-x-0 bottom-0 bg-black/70 p-2 backdrop-blur-sm">
		<Textarea
			{value}
			dir="auto"
			unstyled
			{@attach takeFocus}
			onkeydown={(event) => {
				if (event.key !== 'Escape' || event.isComposing || !onDone) return;
				event.preventDefault();
				event.stopPropagation();
				onDone();
			}}
			oninput={(e) => onChange((e.target as HTMLTextAreaElement).value)}
			placeholder={m.compose_alt_text_placeholder()}
			rows={2}
			class="field-sizing-content max-h-32 w-full resize-none rounded bg-white/10 px-2 py-2 text-base text-white placeholder:text-white/60 focus:ring-2 focus:ring-white/70 focus:outline-none md:py-1 md:text-xs"
			aria-label={m.media_alt_text()}
		/>
		{#if captioning}
			<p class="mt-1 text-xs text-white/80" aria-live="polite">
				{m.compose_alt_text_generating()}
			</p>
		{:else if captionFailure}
			<p dir="auto" class="mt-1 text-ui-start text-xs text-white/80" aria-live="polite">
				{captionFailure}
			</p>
		{:else if captionFailure === null && onRetryCaption}
			<div
				class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-white/80"
				aria-live="polite"
			>
				<span>{m.compose_alt_text_generation_failed()}</span>
				<button
					type="button"
					class="min-h-7 px-1 underline underline-offset-2 hover:text-white focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
					onclick={onRetryCaption}>{m.common_retry()}</button
				>
			</div>
		{/if}
		{#if onDone || hasMaxLength}
			<div class="mt-1 flex items-center justify-between gap-2">
				{#if hasMaxLength}
					<span
						class="text-xs tabular-nums {exceedsMaxLength
							? 'font-medium text-red-300'
							: 'text-white/75'}"
						aria-live="polite"
					>
						{charCount} / {maxLength}
					</span>
				{:else}
					<span></span>
				{/if}
				{#if onDone}
					<button
						type="button"
						class="min-h-7 px-3 text-sm text-white/80 hover:text-white focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none md:text-xs [@media(pointer:coarse)]:min-h-11"
						onclick={onDone}>{m.common_done()}</button
					>
				{/if}
			</div>
		{/if}
	</div>
{:else if variant === 'panel'}
	<div class="space-y-2">
		<label for={fieldId} class="block text-sm font-medium">
			{m.media_alt_text()}
		</label>
		<Textarea
			id={fieldId}
			class="min-h-24 p-3 font-normal"
			dir="auto"
			{value}
			oninput={(e) => {
				saved = false;
				onChange((e.target as HTMLTextAreaElement).value);
			}}
			placeholder={m.media_alt_placeholder()}
			disabled={!canEdit || saving}
		/>
		{#if captioning}
			<p class="text-xs text-muted-foreground" aria-live="polite">
				{m.compose_alt_text_generating()}
			</p>
		{:else if captionFailure}
			<p dir="auto" class="text-ui-start text-xs text-muted-foreground" aria-live="polite">
				{captionFailure}
			</p>
		{:else if captionFailure === null && onRetryCaption}
			<div class="flex flex-wrap items-center gap-2 text-xs text-destructive" aria-live="polite">
				<span>{m.compose_alt_text_generation_failed()}</span>
				<Button size="sm" variant="link" onclick={onRetryCaption}>{m.common_retry()}</Button>
			</div>
		{/if}
		{#if onCommit && canEdit && dirty}
			<Button size="sm" variant="outline" onclick={save} disabled={saving}>
				{#if saving}<ProtectedIcon
						icon="loading"
						class="animate-spin motion-reduce:animate-none"
					/>{/if}
				{m.media_save_alt()}
			</Button>
		{/if}
		<div role="status" class="text-xs wrap-anywhere text-muted-foreground empty:sr-only">
			{saved && !dirty ? m.media_alt_saved() : ''}
		</div>
	</div>
{/if}
