<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { cloudCreationBlock, CloudCreationDenied } from '#lib/cloud-creation.ts';
	import { CloudVideoProjectRepository } from '#lib/video-editor/cloud/project-repository.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StudioToolHeader from '#lib/components/studio-tool-header.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import ProgressBar from '#lib/video-editor/components/progress-bar.svelte';
	import WorkspaceGatePanel from '#lib/video-editor/components/workspace-gate-panel.svelte';
	import { createWorkspaceGate } from '#lib/video-editor/gate/workspace-gate.svelte.ts';
	import { createBlankProject } from '#lib/video-editor/project/defaults.ts';
	import { createSeededProject } from '#lib/video-editor/project/seed-project.ts';
	import { createProject } from '#lib/video-editor/workspace-fs/projects.ts';

	const gate = createWorkspaceGate();
	let attemptedRequest = $state('');
	let error = $state('');
	let busy = $state(false);
	/** What is being added and how far it has come, while Quick trim uploads. */
	let importing = $state({ name: '', progress: 0 });
	let dragging = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);

	const request = $derived.by(() => {
		const name = page.url.searchParams.get('name')?.trim() || m.video_editor_project_untitled();
		const source = page.url.searchParams.get('source');
		const returnPublicationId = page.url.searchParams.get('return')?.trim() || null;
		const quickTrim = page.url.searchParams.get('preset') === 'quick-trim';
		return {
			key: `${name}\u0000${source ?? ''}\u0000${returnPublicationId ?? ''}\u0000${quickTrim}`,
			name,
			source,
			returnPublicationId,
			quickTrim
		};
	});
	let cloudDenied = $state.raw<CloudCreationDenied>();
	const cloudBlock = $derived(cloudCreationBlock(workspaceCtx.currentWorkspace, cloudDenied));
	const cloudWorkspaceId = $derived(
		workspaceCtx.currentWorkspace?.id && !cloudBlock ? workspaceCtx.currentWorkspace.id : undefined
	);
	const workspaceSettled = $derived(
		!workspaceCtx.loading || Boolean(workspaceCtx.currentWorkspace)
	);
	const storageReady = $derived(
		Boolean(cloudWorkspaceId) || (workspaceSettled && gate.state === 'ready')
	);
	/** Quick trim asks for files first, unless the Composer already handed one over. */
	const choosingFiles = $derived(request.quickTrim && !request.source);
	const checkoutHref = $derived(
		resolveAppPath(
			`/checkout?redirect=${encodeURIComponent(`${page.url.pathname}${page.url.search}`)}`
		)
	);

	$effect(() => {
		if (!storageReady || choosingFiles || attemptedRequest === request.key) return;
		attemptedRequest = request.key;
		error = '';
		void createAndOpen();
	});

	function editorHref(projectId: string, cloud: boolean, source: string | null): string {
		const query = new URLSearchParams();
		if (cloud) query.set('storage', 'cloud');
		if (source) query.set('source', source);
		if (request.returnPublicationId) query.set('return', request.returnPublicationId);
		return resolveAppPath(`/video-editor/${projectId}${query.size > 0 ? `?${query}` : ''}`);
	}

	async function createAndOpen(): Promise<void> {
		try {
			const project = createBlankProject(request.name);
			if (request.quickTrim) project.snapCutsToKeyframes = true;
			const workspaceId = cloudWorkspaceId;
			if (workspaceId) {
				const repository = new CloudVideoProjectRepository(workspaceId);
				await repository.createWithId(project.id, project.name, project);
			} else await createProject(project);
			await goto(editorHref(project.id, Boolean(workspaceId), request.source), {
				replaceState: true
			});
		} catch (cause) {
			if (cause instanceof CloudCreationDenied) {
				cloudDenied = cause;
				attemptedRequest = '';
				return;
			}
			error = toUserMessage(cause, m.video_editor_create_failed());
		}
	}

	async function trim(files: readonly File[]): Promise<void> {
		const media = files.filter(
			(file) => file.type.startsWith('video/') || file.type.startsWith('audio/') || !file.type
		);
		if (media.length === 0 || busy) return;
		busy = true;
		importing = { name: media[0]!.name, progress: 0.02 };
		error = '';
		const seed = {
			name: media[0]!.name.replace(/\.[^.]+$/u, '') || request.name,
			sources: media.map((file) => ({ file })),
			snapCutsToKeyframes: true,
			// Quick trim cuts one source; several files open in the full editor.
			quickTrim: media.length === 1,
			onProgress: (progress: number) =>
				(importing.progress = Math.max(importing.progress, progress))
		};
		try {
			const workspaceId = cloudWorkspaceId;
			let result;
			try {
				result = await createSeededProject(seed, workspaceId);
			} catch (cause) {
				if (!(cause instanceof CloudCreationDenied)) throw cause;
				cloudDenied = cause;
				if (gate.state !== 'ready') {
					busy = false;
					return;
				}
				result = await createSeededProject(seed, undefined);
			}
			await goto(editorHref(result.projectId, result.storage === 'cloud', null), {
				replaceState: true
			});
		} catch (cause) {
			busy = false;
			error = toUserMessage(cause, m.video_editor_create_failed());
		}
	}

	function drop(event: DragEvent): void {
		event.preventDefault();
		dragging = false;
		void trim([...(event.dataTransfer?.files ?? [])]);
	}

	function retry(): void {
		attemptedRequest = '';
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.video_editor_title())}</title>
	<meta
		name="description"
		content="Record or import footage, edit for four social formats, and export without a watermark."
	/>
	<link rel="canonical" href="https://app.openpo.st/video-editor/new" />
	<meta property="og:site_name" content="OpenPost" />
	<meta property="og:type" content="website" />
	<meta property="og:title" content="Free social media video editor - OpenPost Video Editor" />
	<meta
		property="og:description"
		content="Record or import footage, edit for four social formats, and export without a watermark."
	/>
	<meta property="og:url" content="https://app.openpo.st/video-editor/new" />
	<meta property="og:image" content="https://app.openpo.st/og/app-video-editor.png" />
	<meta property="og:image:secure_url" content="https://app.openpo.st/og/app-video-editor.png" />
	<meta property="og:image:type" content="image/png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta property="og:image:alt" content="Video Editor OpenPost editor social preview." />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content="Free social media video editor - OpenPost Video Editor" />
	<meta
		name="twitter:description"
		content="Record or import footage, edit for four social formats, and export without a watermark."
	/>
	<meta name="twitter:image" content="https://app.openpo.st/og/app-video-editor.png" />
	<meta name="twitter:image:alt" content="Video Editor OpenPost editor social preview." />
</svelte:head>

<div
	class="video-editor-theme flex min-h-dvh flex-col bg-[var(--video-editor-canvas)] text-[var(--video-editor-text)]"
>
	<StudioToolHeader
		tool={request.quickTrim ? m.video_editor_quick_trim_title() : m.editor_start_video_title()}
	/>

	<main class="flex flex-1 flex-col items-center justify-center px-4 py-10">
		{#if !workspaceSettled}
			<PageLoading label={m.editors_loading()} />
		{:else if !storageReady}
			<div class="flex w-full max-w-md flex-col items-center gap-4">
				{#if cloudBlock}
					{@const canChoosePlan =
						cloudBlock === 'plan' && workspaceCtx.currentWorkspace?.organization_role !== 'member'}
					{#snippet choosePlan()}
						<Button size="sm" class="pointer-coarse:min-h-11" variant="outline" href={checkoutHref}
							>{m.settings_choose_plan()}</Button
						>
					{/snippet}
					<InlineNotice
						size="compact"
						class="w-full"
						message={cloudBlock === 'plan'
							? m.video_editor_cloud_plan_required()
							: m.video_editor_cloud_edit_required()}
						actions={canChoosePlan ? choosePlan : undefined}
					/>
				{/if}
				<WorkspaceGatePanel {gate} />
			</div>
		{:else if choosingFiles && !busy}
			<section
				class={[
					'flex w-full max-w-lg flex-col items-center gap-4 rounded-xl border border-dashed px-6 py-10 text-center transition-colors motion-reduce:transition-none',
					dragging
						? 'border-[var(--video-editor-accent)] bg-[var(--video-editor-accent-faint)]'
						: 'border-[var(--video-editor-border)]'
				]}
				aria-labelledby="quick-trim-title"
				data-quick-trim
				ondragover={(event) => {
					event.preventDefault();
					dragging = true;
				}}
				ondragleave={() => (dragging = false)}
				ondrop={drop}
			>
				<ThemeIcon role="video" class="size-8 text-[var(--video-editor-muted)]" />
				<div class="space-y-1">
					<h1 id="quick-trim-title" class="text-lg font-semibold">
						{m.video_editor_quick_trim_drop()}
					</h1>
					<p class="text-sm text-[var(--video-editor-muted)]">
						{m.video_editor_quick_trim_multiple()}
					</p>
				</div>
				<Button onclick={() => fileInput?.click()}
					>{m.video_editor_quick_trim_choose_files()}</Button
				>
				<Input
					bind:ref={fileInput}
					class="hidden"
					type="file"
					multiple
					accept="video/*,audio/*,.mkv,.mov"
					onchange={(event) => void trim([...(event.currentTarget.files ?? [])])}
				/>
				{#if error}
					<InlineNotice tone="error" size="compact" message={error} />
				{/if}
			</section>
		{:else if error}
			<div class="w-full max-w-md">
				<InlineNotice tone="error">{error}</InlineNotice>
				<div class="mt-4 flex justify-center gap-2">
					<Button variant="outline" href="/video-editor">{m.video_editor_go_back()}</Button>
					<Button onclick={retry}>{m.common_retry()}</Button>
				</div>
			</div>
		{:else if busy}
			<div class="flex w-full max-w-lg flex-col items-center gap-3 px-6 py-10 text-center">
				<p class="max-w-full truncate text-lg font-semibold" dir="auto">{importing.name}</p>
				<ProgressBar
					value={importing.progress}
					label={importing.name}
					class="h-1 w-64 max-w-full overflow-hidden rounded-full"
				/>
				<p class="text-sm text-[var(--video-editor-muted)]" role="status">
					{m.video_editor_quick_trim_importing()}
				</p>
			</div>
		{:else}
			<PageLoading label={m.editors_loading()} />
		{/if}
	</main>
</div>
