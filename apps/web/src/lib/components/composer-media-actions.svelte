<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import GridAltEditor from './grid-alt-editor.svelte';

	interface Props {
		mediaId: string;
		altTexts: Map<string, string>;
		altTextMaxLength?: number;
		captioningIds: Set<string>;
		failedCaptionIds: Set<string>;
		editing: boolean;
		overlay?: boolean;
		editBusy?: boolean;
		onEdit?: () => void;
		onRemove: () => void;
		onAltText: (mediaId: string, alt: string) => void;
		onToggleAlt: () => void;
		onRetryCaption: (mediaId: string) => void;
		onDoneAlt: () => void;
	}
	let {
		mediaId,
		altTexts,
		altTextMaxLength,
		captioningIds,
		failedCaptionIds,
		editing,
		overlay = false,
		editBusy = false,
		onEdit,
		onRemove,
		onAltText,
		onToggleAlt,
		onRetryCaption,
		onDoneAlt
	}: Props = $props();

	const buttonClass = $derived([
		'inline-flex size-11 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:size-8 [@media(pointer:coarse)]:size-11',
		overlay
			? 'bg-black/75 text-white hover:bg-black/90 focus-visible:ring-white'
			: 'text-muted-foreground hover:bg-muted hover:text-foreground'
	]);
	const altLabel = $derived(
		captioningIds.has(mediaId)
			? m.compose_alt_text_generating()
			: altTexts.get(mediaId)
				? m.media_alt_text()
				: m.media_add_alt_text()
	);
</script>

<div
	class={overlay
		? 'absolute end-2 top-2 z-10 flex gap-1'
		: '@container flex flex-wrap items-center justify-end pt-1'}
	data-testid="composer-media-actions"
>
	{#if onEdit}
		<button
			type="button"
			class={[
				buttonClass,
				!overlay && 'me-auto text-sm @min-[12rem]:w-auto @min-[12rem]:gap-1.5 @min-[12rem]:px-2'
			]}
			aria-label={m.media_edit_image_editor()}
			title={m.media_edit_image_editor()}
			disabled={editBusy}
			onclick={(event) => {
				event.stopPropagation();
				onEdit();
			}}
		>
			{#if editBusy}
				<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
			{:else}
				<ThemeIcon role="edit" class="size-4" />
			{/if}
			{#if !overlay}<span class="hidden @min-[12rem]:inline">{m.common_edit()}</span>{/if}
		</button>
	{/if}
	<button
		type="button"
		class={buttonClass}
		aria-label={altLabel}
		title={altLabel}
		aria-expanded={editing}
		onclick={(e) => {
			e.stopPropagation();
			onToggleAlt();
		}}
	>
		{#if captioningIds.has(mediaId)}
			<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
		{:else}
			<span
				class={[
					'rounded px-0.5 text-[0.625rem] leading-4 font-semibold',
					altTexts.get(mediaId) ? 'bg-current/10' : 'border border-current/50'
				]}>{m.compose_alt_short()}</span
			>
		{/if}
	</button>
	<button
		type="button"
		class={[buttonClass, overlay ? 'hover:bg-red-600' : 'hover:text-destructive']}
		aria-label={m.compose_remove_media()}
		title={m.compose_remove_media()}
		onclick={(e) => {
			e.stopPropagation();
			onRemove();
		}}
	>
		<ThemeIcon role="close" class="size-4" />
	</button>
</div>
<GridAltEditor
	open={editing}
	{mediaId}
	value={altTexts.get(mediaId) ?? ''}
	maxLength={altTextMaxLength}
	captioning={captioningIds.has(mediaId)}
	captionFailed={failedCaptionIds.has(mediaId)}
	variant="inline"
	onChange={(next) => onAltText(mediaId, next)}
	onRetryCaption={() => onRetryCaption(mediaId)}
	onDone={onDoneAlt}
/>
