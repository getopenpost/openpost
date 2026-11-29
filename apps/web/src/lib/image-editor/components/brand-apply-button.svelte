<!-- Applies the workspace brand kit to every page as one undoable step, then offers Undo. -->
<script lang="ts">
	import { Tip } from '$lib/components/ui/tooltip';
	import { Button } from '$lib/components/ui/button';
	import { ThemeIcon } from '$lib/themes/icons';
	import { showToast } from '$lib/toast';
	import { m } from '$lib/paraglide/messages';
	import { useImageEditor } from '../editor.svelte';

	let { class: className = '' }: { class?: string } = $props();
	const editor = useImageEditor();
	const pageCount = $derived(editor.document?.pages.length ?? 0);

	function apply(): void {
		const changes = editor.applyBrand('all');
		if (changes === 0) {
			showToast(m.image_editor_brand_already_applied(), 'info');
			return;
		}
		showToast(
			pageCount > 1
				? m.image_editor_brand_applied_pages({ count: pageCount })
				: m.image_editor_brand_applied(),
			'success',
			{ actionLabel: m.image_editor_undo(), onAction: () => editor.undo() }
		);
	}
</script>

<Tip label={m.image_editor_apply_brand_help()}>
	{#snippet trigger(props)}
		<Button
			{...props}
			variant="outline"
			size="sm"
			class={['h-8 [@media(pointer:coarse)]:h-11', className]}
			disabled={!editor.canEdit}
			onclick={apply}
		>
			<ThemeIcon role="appearance" />
			{pageCount > 1 ? m.image_editor_apply_brand_all_pages() : m.image_editor_apply_brand()}
		</Button>
	{/snippet}
</Tip>
