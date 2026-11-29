<script lang="ts">
	import { toUserMessage } from '$lib/errors';
	import { appBranding } from '$lib/app-branding.svelte';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { CloudVideoProjectRepository } from '$lib/video-editor/cloud/project-repository';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '$lib/app-path';
	import InlineNotice from '$lib/components/inline-notice.svelte';
	import Logo from '$lib/components/Logo.svelte';
	import PageLoading from '$lib/components/page-loading.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { m } from '$lib/paraglide/messages';
	import { ThemeIcon } from '$lib/themes/icons';
	import WorkspaceGatePanel from '$lib/video-editor/components/workspace-gate-panel.svelte';
	import { createWorkspaceGate } from '$lib/video-editor/gate/workspace-gate.svelte';
	import { createBlankProject } from '$lib/video-editor/project/defaults';
	import { createSeededProject } from '$lib/video-editor/project/seed-project';
	import { createProject } from '$lib/video-editor/workspace-fs/projects';

	const gate = createWorkspaceGate();
	let attemptedRequest = $state('');
	let error = $state('');
	let busy = $state(false);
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
	const storageReady = $derived(
		Boolean(workspaceCtx.currentWorkspace?.id) || gate.state === 'ready'
	);
	/** Quick trim asks for files first, unless the Composer already handed one over. */
	const choosingFiles = $derived(request.quickTrim && !request.source);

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
			const workspaceId = workspaceCtx.currentWorkspace?.id;
			if (workspaceId) {
				const repository = new CloudVideoProjectRepository(workspaceId);
				await repository.createWithId(project.id, project.name, project);
			} else await createProject(project);
			await goto(editorHref(project.id, Boolean(workspaceId), request.source), {
				replaceState: true
			});
		} catch (cause) {
			error = toUserMessage(cause, m.video_editor_create_failed());
		}
	}

	async function trim(files: readonly File[]): Promise<void> {
		const media = files.filter(
			(file) => file.type.startsWith('video/') || file.type.startsWith('audio/') || !file.type
		);
		if (media.length === 0 || busy) return;
		busy = true;
		error = '';
		try {
			const workspaceId = workspaceCtx.currentWorkspace?.id;
			const result = await createSeededProject(
				{
					name: media[0]!.name.replace(/\.[^.]+$/u, '') || request.name,
					sources: media.map((file) => ({ file })),
					snapCutsToKeyframes: true,
					// Quick trim cuts one source; several files open in the full editor.
					quickTrim: media.length === 1
				},
				workspaceId
			);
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
	<header class="border-b border-[var(--video-editor-border)] px-4 py-2">
		<a
			href="/video-editor"
			class="flex w-fit items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)]"
		>
			<Logo class="h-5 w-auto" />
			<span class="text-sm font-semibold">{m.video_editor_title()}</span>
		</a>
	</header>

	<main class="flex flex-1 flex-col items-center justify-center px-4 py-10">
		{#if !storageReady}
			<WorkspaceGatePanel {gate} />
		{:else if choosingFiles && !busy}
			<section
				class={[
					'flex w-full max-w-lg flex-col items-center gap-4 rounded-xl border border-dashed px-6 py-10 text-center transition-colors',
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
						{m.video_editor_quick_trim_title()}
					</h1>
					<p class="max-w-sm text-sm text-[var(--video-editor-muted)]">
						{m.video_editor_quick_trim_hint()}
					</p>
				</div>
				<Button onclick={() => fileInput?.click()}>{m.video_editor_quick_trim_choose()}</Button>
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
		{:else}
			<PageLoading label={busy ? m.video_editor_quick_trim_importing() : m.editors_loading()} />
		{/if}
	</main>
</div>
