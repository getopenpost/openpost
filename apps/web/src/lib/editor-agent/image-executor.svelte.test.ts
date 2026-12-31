/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Replies are JSON records of the MCP contract. */
import { beforeEach, describe, expect, it } from 'vitest';
import { ImageEditorController } from '#lib/image-editor/editor.svelte.ts';
import type { EditorAgentRequest } from './browser-relay';
import { handleImageAgentRequest } from './image-executor';

let editor: ImageEditorController;
let requests = 0;

beforeEach(() => {
	editor = new ImageEditorController();
	editor.load({
		id: 'design',
		workspace_id: 'workspace',
		created_by_id: 'user',
		revision: 1,
		can_edit: true,
		created_at: '2026-12-30T00:00:00Z',
		updated_at: '2026-12-30T00:00:00Z',
		document: {
			schema_version: 2,
			title: 'Thumbnail',
			preset_key: 'youtube-thumbnail',
			width_px: 1280,
			height_px: 720,
			brand_kit_revision: 0,
			export_defaults: { format: 'png', quality: 1, matte_color: '#ffffff' },
			pages: [{ id: 'page', name: 'Page 1', background_color: '#201f1f', layers: [] }]
		}
	});
});

async function ask(operation: string, args: Record<string, unknown> = {}) {
	const request: Partial<EditorAgentRequest> = {
		id: `request-${++requests}`,
		operation,
		arguments: { project_id: 'design', ...args }
	};
	const context: Partial<Parameters<typeof handleImageAgentRequest>[2]> = {
		saveNow: async () => true
	};
	return await handleImageAgentRequest(
		editor,
		// SAFETY: the relay sends exactly these fields for an image operation.
		request as EditorAgentRequest,
		// SAFETY: edits only save; the other hooks belong to exports.
		context as Parameters<typeof handleImageAgentRequest>[2]
	);
}
const add = (name: string, y: number, extra: Record<string, unknown> = {}) => ({
	kind: 'text.add',
	args: { text: name, name, x: 100, y, width: 900, size: 160, color: '#ffffff', ...extra }
});
const names = () => editor.document!.pages[0]!.layers.map((layer) => layer.name);

describe('a reply to an image edit', () => {
	it('lists the problems of the changed page with a fix that solves them', async () => {
		const reply = await ask('image_edit', { actions: [add('12:40', 100, { size: 30 })] });
		// SAFETY: every finding in a reply has this shape.
		const checks = reply.checks as { code: string; fix?: { kind: string; args: object } }[];
		expect(checks.map(({ code }) => code)).toContain('small_text');
		const { fix } = checks.find(({ code }) => code === 'small_text')!;
		const fixed = await ask('image_edit', { actions: [fix] });
		// SAFETY: every finding in a reply has this shape.
		const left = fixed.checks as { code: string }[];
		expect(left.map(({ code }) => code)).not.toContain('small_text');
	});

	it('shows a thumbnail with its small views only when asked', async () => {
		const silent = await ask('image_edit', { actions: [add('One', 60)] });
		expect(silent).not.toHaveProperty('image_base64');
		const shown = await ask('image_edit', { preview: true, actions: [add('Two', 360)] });
		// 640 by 360 for the page, a gap of 12, and 180 for the view 320 wide.
		expect(shown).toMatchObject({ mime_type: 'image/jpeg', width_px: 640, height_px: 552 });
		const bytes = Uint8Array.from(atob(String(shown.image_base64)), (letter) =>
			letter.charCodeAt(0)
		);
		const picture = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
		expect([picture.width, picture.height]).toEqual([640, 552]);
	});
});

describe('undo by an agent', () => {
	it('walks back and forth through its edits', async () => {
		await ask('image_edit', { actions: [add('One', 60)] });
		await ask('image_edit', { actions: [add('Two', 360)] });
		await ask('editor_history_undo');
		expect(names()).toEqual(['One']);
		await ask('editor_history_undo');
		expect(names()).toEqual([]);
		await ask('editor_history_redo');
		await ask('editor_history_redo');
		expect(names()).toEqual(['One', 'Two']);
	});

	it('never undoes what a person did after it', async () => {
		await ask('image_edit', { actions: [add('One', 60)] });
		editor.selectedLayerIDs = [editor.document!.pages[0]!.layers[0]!.id];
		editor.duplicateSelected();
		await expect(ask('editor_history_undo')).rejects.toThrow('A later change');
		expect(names()).toHaveLength(2);
	});
});
