<script lang="ts">
	import { tick } from 'svelte';
	import type { components } from '#lib/api/types.js';
	import PublicationReviewControl from '#lib/components/publication-review-control.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Panel from '@openpost/ui/components/panel';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import ComposerRepostControl from '../composer-repost-control.svelte';
	import type { Publication } from './composer-host';

	interface Props {
		open: boolean;
		workspaceId: string;
		publicationId: string;
		reviewState: string;
		/** Saves the draft so the review link points at current content. */
		prepareReview: () => Promise<Publication>;
		onReviewChanged: (publication: Publication) => void | Promise<void>;
		/** Set to true with `open` to go straight to the client review dialog. */
		reviewRequested?: boolean;
		sourcePlatforms: string[];
		repostOverride: components['schemas']['Override'];
		/** Disables repost edits while the composer saves or submits. */
		busy: boolean;
		onRepostChange: () => void;
		onOpenVersionHistory?: () => void;
		onCopyAsDraft?: () => void | Promise<void>;
		copyingDraft?: boolean;
	}

	// Per-post settings: version history, copying, client review, and repost behavior.
	let {
		open = $bindable(),
		workspaceId,
		publicationId,
		reviewState,
		prepareReview,
		onReviewChanged,
		reviewRequested = $bindable(false),
		sourcePlatforms,
		repostOverride = $bindable(),
		busy,
		onRepostChange,
		onOpenVersionHistory,
		onCopyAsDraft,
		copyingDraft = false
	}: Props = $props();

	async function openVersionHistory() {
		open = false;
		await tick();
		onOpenVersionHistory?.();
	}
</script>

<!-- Every setting here applies as it changes, so only a copy in progress holds the panel. -->
<Panel.Root bind:open onBeforeClose={() => !copyingDraft}>
	<!-- A few short choices: the card is as tall as they are, up to the window. -->
	<Panel.Content
		size="sm"
		class="sm:bottom-auto sm:max-h-[calc(100dvh-1.5rem)]"
		data-testid="composer-settings-sheet"
	>
		<Panel.Header title={m.compose_post_settings()} />
		<Panel.Body class="grid content-start gap-4">
			<!-- The review control draws nothing in workspaces without client reviews. -->
			<div class="hidden has-[>button]:block">
				<PublicationReviewControl
					{workspaceId}
					{publicationId}
					{reviewState}
					prepare={prepareReview}
					onChanged={onReviewChanged}
					bind:openRequest={reviewRequested}
				/>
			</div>
			<ComposerRepostControl
				workspaceID={workspaceId}
				{sourcePlatforms}
				bind:value={repostOverride}
				disabled={!workspaceId || busy}
				onChange={onRepostChange}
			/>
			{#if onOpenVersionHistory || onCopyAsDraft}
				<div class="-mx-3 grid gap-0.5 border-t pt-2">
					{#if onOpenVersionHistory}
						<Button
							type="button"
							variant="ghost"
							class="w-full justify-start gap-3 px-3"
							onclick={openVersionHistory}
						>
							<ThemeIcon role="history" class="size-4 text-muted-foreground" />
							{m.common_version_history()}
						</Button>
					{/if}
					{#if onCopyAsDraft}
						<Button
							type="button"
							variant="ghost"
							class="w-full justify-start gap-3 px-3"
							onclick={onCopyAsDraft}
							disabled={copyingDraft}
						>
							{#if copyingDraft}
								<ProtectedIcon
									icon="loading"
									class="size-4 animate-spin text-muted-foreground motion-reduce:animate-none"
								/>
								{m.publication_copying()}
							{:else}
								<ThemeIcon role="copy" class="size-4 text-muted-foreground" />
								{m.publication_copy_as_draft()}
							{/if}
						</Button>
					{/if}
				</div>
			{/if}
		</Panel.Body>
	</Panel.Content>
</Panel.Root>
