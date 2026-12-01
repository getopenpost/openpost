<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { useImageEditor } from '../editor.svelte';
	import type { OpenPostFabricAdapter } from '../fabric-adapter';
	import type { SelectionPoint } from '../selection';

	interface Props {
		adapter: () => OpenPostFabricAdapter | null;
		documentPoint: (
			event: Pick<PointerEvent, 'clientX' | 'clientY'>,
			outside?: 'reject' | 'clamp' | 'allow'
		) => SelectionPoint | null;
		announce: (message: string) => void;
	}

	let { adapter, documentPoint, announce }: Props = $props();

	const editor = useImageEditor();
	let cycleGesture = $state.raw<{
		pointerID: number;
		clientX: number;
		clientY: number;
		layerIDs: string[];
	} | null>(null);

	function layerName(id: string): string {
		return editor.activePage?.layers.find((layer) => layer.id === id)?.name ?? id;
	}

	/** Begin an alt-click cycle through stacked layers. */
	export function cycleStart(event: PointerEvent): void {
		if (!event.altKey || event.button !== 0 || editor.activeTool !== 'select' || !adapter()) return;
		const point = documentPoint(event, 'reject');
		if (!point) return;
		const layerIDs = adapter()?.layerIDsAtPoint(point) ?? [];
		if (layerIDs.length < 2) return;
		cycleGesture = {
			pointerID: event.pointerId,
			clientX: event.clientX,
			clientY: event.clientY,
			layerIDs
		};
	}

	/** Finish an alt-click cycle, selecting the next stacked layer. */
	export function cycleFinish(event: PointerEvent): void {
		const gesture = cycleGesture;
		cycleGesture = null;
		if (
			!gesture ||
			gesture.pointerID !== event.pointerId ||
			Math.hypot(event.clientX - gesture.clientX, event.clientY - gesture.clientY) > 5
		)
			return;
		const current = gesture.layerIDs.findIndex((id) => editor.selectedLayerIDs.includes(id));
		const nextID = gesture.layerIDs[(current + 1) % gesture.layerIDs.length];
		editor.selectLayer(nextID);
		announce(m.image_editor_layer_cycled({ name: layerName(nextID) }));
		event.preventDefault();
		event.stopPropagation();
	}

	export function cycleCancel(): void {
		cycleGesture = null;
	}

	/** Cancel an alt-click cycle; returns whether one was active (for Escape precedence). */
	export function dismiss(): boolean {
		const wasActive = cycleGesture !== null;
		cycleGesture = null;
		return wasActive;
	}
</script>
