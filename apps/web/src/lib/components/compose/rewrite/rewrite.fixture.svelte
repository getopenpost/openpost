<script lang="ts">
	import { onMount } from 'svelte';
	import type { PostTextValue } from '@openpost/platform-text/mentions';
	// The source component, so the editor contract is tested without a package build.
	import PostEditor from '../../../../../../../packages/ui/src/lib/components/post-editor.svelte';
	import type { PlatformLimit } from '#lib/platform-limits.ts';
	import type { rewritePostText } from '#lib/post-builder/client.ts';
	import { ComposerRewrite, type RewriteEditor } from './composer-rewrite.svelte';
	import RewriteBar from './rewrite-bar.svelte';

	let {
		initial,
		request,
		limits = [],
		onvalue,
		onready
	}: {
		initial: PostTextValue;
		request: typeof rewritePostText;
		limits?: PlatformLimit[];
		onvalue: (value: PostTextValue) => void;
		onready: (rewrite: ComposerRewrite) => void;
	} = $props();

	// svelte-ignore state_referenced_locally
	let value = $state.raw(initial);
	let editor = $state<RewriteEditor>();
	// svelte-ignore state_referenced_locally
	const rewrite = new ComposerRewrite(
		{
			workspaceId: 'workspace',
			enabled: true,
			source: () => editor && { editor, value, limits, accountIds: ['a'], voiceProfileId: '' }
		},
		request
	);
	onMount(() => onready(rewrite));
</script>

<svelte:window
	onkeydowncapture={(event) => {
		const inText = event.target instanceof Element && Boolean(event.target.closest('#post'));
		const used =
			event.key === 'j' && (event.metaKey || event.ctrlKey)
				? rewrite.open('post')
				: rewrite.key(event, inText);
		if (used) event.preventDefault();
	}}
/>
<div style="padding: 120px 24px; width: 560px">
	<PostEditor
		bind:this={
			() => editor, (instance: unknown) => (editor = instance as RewriteEditor | undefined)
		}
		id="post"
		label="Post text"
		{value}
		onchange={(next: PostTextValue) => {
			value = next;
			onvalue(next);
		}}
		onselect={(range: { start: number; end: number } | null) => rewrite.selected('post', range)}
		onmarkslost={rewrite.close}
	/>
</div>
<RewriteBar {rewrite} phone={false} area={() => document.documentElement.getBoundingClientRect()} />
