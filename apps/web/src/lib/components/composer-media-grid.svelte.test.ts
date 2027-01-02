import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import { ComposerSessionMediaQueue } from '#lib/composer/media-queue.ts';
import ComposerMediaGrid from './composer-media-grid.svelte';
import '../../routes/layout.css';

async function grid() {
	const onReorder = vi.fn();
	await render(ComposerMediaGrid, {
		mediaIds: ['one', 'two'],
		mediaCount: 2,
		postIndex: 0,
		editor: { canEditImage: () => false, editingMediaId: '', editImage: vi.fn() },
		altTexts: new Map(),
		captioningIds: new Set<string>(),
		captionFailures: new Map<string, string | null>(),
		pendingUploads: [],
		queue: new ComposerSessionMediaQueue({
			upload: vi.fn(),
			onComplete: vi.fn(),
			onChange: vi.fn(),
			errorMessage: vi.fn()
		}),
		isVideoMedia: () => false,
		onRemoveMedia: vi.fn(),
		onReorder,
		onAltText: vi.fn(),
		onRetryCaption: vi.fn()
	});
	const strip = page.getByTestId('composer-media-strip').element();
	const [first, second] = strip.querySelectorAll('[data-media-tile]');
	function pointer(event: string, id = 1) {
		const { x, y } = (event === 'pointerdown' ? first : second).getBoundingClientRect();
		first.dispatchEvent(
			new PointerEvent(event, {
				pointerId: id,
				bubbles: true,
				isPrimary: true,
				clientX: x + 10,
				clientY: y + 10
			})
		);
	}
	pointer('pointerdown');
	pointer('pointermove');
	await vi.waitFor(() => expect(strip.firstElementChild).toBe(second));
	return { pointer, onReorder, strip, first };
}

it('restores the original order when the window loses focus mid-drag', async () => {
	const { pointer, onReorder, strip, first } = await grid();
	window.dispatchEvent(new Event('blur'));
	pointer('pointerup');
	expect(onReorder).not.toHaveBeenCalled();
	await vi.waitFor(() => expect(strip.firstElementChild).toBe(first));
});

it('ignores a second pointer release and cancels the actual drag on pointercancel', async () => {
	const { pointer, onReorder, strip, first } = await grid();
	pointer('pointerup', 2);
	pointer('pointercancel');
	expect(onReorder).not.toHaveBeenCalled();
	await vi.waitFor(() => expect(strip.firstElementChild).toBe(first));
});
