import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ThemeLibrary from './theme-library.svelte';

it('drops queued theme assignments when the workspace picker unmounts', async () => {
	const saving = Promise.withResolvers<void>();
	const onSelect = vi.fn(() => saving.promise);
	const screen = await render(ThemeLibrary, { canManageWorkspace: true, onSelect });
	const choices = screen.container.querySelectorAll<HTMLButtonElement>(
		'[data-theme-choice][aria-checked="false"]'
	);
	choices[0].click();
	choices[1].click();
	expect(onSelect).toHaveBeenCalledOnce();
	await screen.unmount();
	saving.resolve();
	await saving.promise;
	expect(onSelect).toHaveBeenCalledOnce();
});

it('lets Escape cancel a hover before its delayed preview starts', async () => {
	const onTry = vi.fn();
	const screen = await render(ThemeLibrary, { canManageWorkspace: true, onSelect: vi.fn(), onTry });
	const choice = screen.container.querySelector<HTMLButtonElement>(
		'[data-theme-choice][aria-checked="false"]'
	)!;
	vi.useFakeTimers();
	try {
		choice.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		await vi.advanceTimersByTimeAsync(200);
		expect(onTry).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
	}
});
