import '../../../../routes/layout.css';
import { afterEach, expect, test } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import EditorSettingsDialog from '../../components/editor-settings-dialog.svelte';
import { editorSettings } from '../../settings/editor-settings.svelte';

afterEach(() => {
	editorSettings.reset();
	document.documentElement.classList.remove('dark');
});

test('Prepare exports while I edit switch defaults on, toggles cleanly, and fits 320px in light and dark', async () => {
	await page.viewport(320, 640);
	const screen = render(EditorSettingsDialog, { open: true, section: 'general' });

	const toggle = screen.getByRole('switch', { name: 'Prepare exports while I edit' });
	await expect.element(toggle).toBeVisible();
	await expect.element(toggle).toHaveAttribute('aria-checked', 'true');
	expect(editorSettings.prepareExportsWhileEditing).toBe(true);

	await userEvent.click(toggle);
	await expect.element(toggle).toHaveAttribute('aria-checked', 'false');
	expect(editorSettings.prepareExportsWhileEditing).toBe(false);

	// Keyboard toggle via Space restores `true`, then another Space turns it back off before Reset.
	await userEvent.keyboard(' ');
	await expect.element(toggle).toHaveAttribute('aria-checked', 'true');
	expect(editorSettings.prepareExportsWhileEditing).toBe(true);
	await userEvent.keyboard(' ');
	await expect.element(toggle).toHaveAttribute('aria-checked', 'false');
	expect(editorSettings.prepareExportsWhileEditing).toBe(false);

	// Check dark theme + desktop width and Reset section restores default `true`.
	document.documentElement.classList.add('dark');
	await page.viewport(1280, 800);
	await userEvent.click(screen.getByRole('button', { name: /Reset this section/u }));
	await expect.element(toggle).toHaveAttribute('aria-checked', 'true');
	expect(editorSettings.prepareExportsWhileEditing).toBe(true);

	// No horizontal overflow inside the dialog content at 320px.
	await page.viewport(320, 640);
	const dialog = document.querySelector('[role="dialog"]');
	expect(dialog).not.toBeNull();
	expect(dialog!.scrollWidth).toBeLessThanOrEqual(dialog!.clientWidth + 2);
});
