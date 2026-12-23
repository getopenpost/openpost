<script lang="ts">
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { parseDate } from '@internationalized/date';
	import { formatDay } from '#lib/calendar/calendar-format.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import FileDropOverlay from './file-drop-overlay.svelte';

	/** Pages about posts, where a dropped picture can only mean a new one. The composer, Media and
	 * the editors take files themselves. */
	const pages = [
		/^\/publications$/,
		/^\/calendar$/,
		/^\/inbox(\/|$)/,
		/^\/analytics(\/|$)/,
		/^\/ideate$/
	];
	const listening = $derived(
		Boolean(workspaceCtx.currentWorkspace?.can_edit) &&
			pages.some((path) => path.test(page.url.pathname))
	);
	let dragging = $state(false);
	/** The calendar day under the pointer, which the new post is planned for. */
	let day = $state('');
	let expiry: ReturnType<typeof setTimeout> | undefined;

	function end() {
		clearTimeout(expiry);
		dragging = false;
		day = '';
	}
	onDestroy(end);

	const dayLabel = (value: string) =>
		formatDay(parseDate(value), { weekday: 'short', month: 'short', day: 'numeric' });
	const holdsFiles = (event: DragEvent) =>
		listening && !event.defaultPrevented && Boolean(event.dataTransfer?.types.includes('Files'));
	const layerOpen = () => Boolean(document.querySelector('[role="dialog"], [role="alertdialog"]'));

	function over(event: DragEvent) {
		if (!holdsFiles(event)) return;
		event.preventDefault();
		if (layerOpen()) {
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
			return;
		}
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
		dragging = true;
		const cell = event.target instanceof Element && event.target.closest('[data-calendar-day]');
		day = (cell && cell.getAttribute('data-calendar-day')) || '';
		// A cancelled native drag can stop sending dragover without a final dragleave.
		clearTimeout(expiry);
		expiry = setTimeout(end, 1000);
	}

	function drop(event: DragEvent) {
		if (!holdsFiles(event)) return;
		event.preventDefault();
		const accepted = dragging;
		const date = day;
		end();
		const files = Array.from(event.dataTransfer?.files ?? []);
		if (!accepted || !files.length || !ui.startNewPost()) return;
		ui.pendingComposerFiles = files;
		void goto(resolveAppPath(date ? `/?date=${date}` : '/'));
	}
</script>

<svelte:window
	ondragover={over}
	ondragleave={(event) => {
		// Leaving the window has no element to go to; crossing elements inside it does.
		if (!event.relatedTarget) end();
	}}
	ondrop={drop}
/>

{#if dragging}
	<FileDropOverlay
		icon="compose"
		label={day ? m.compose_drop_new_post_day({ day: dayLabel(day) }) : m.compose_drop_new_post()}
	/>
{/if}
