import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from '$app/state';
import { client, type Workspace } from '#lib/api/client.ts';
import { blankImageEditorDocument } from '#lib/image-editor/document.ts';
import {
	createGuestImageEditorDesign,
	deleteGuestImageEditorDesign,
	listGuestImageEditorDesigns,
	loadGuestImageEditorDesign
} from '#lib/image-editor/local-persistence.ts';
import type { ImageEditorPreset, ImageEditorTemplate } from '#lib/image-editor/types.ts';
import { queryClient } from '#lib/query/client.ts';
import { imageEditorQueryAPI } from '#lib/query/image-editor.ts';
import { mediaQueryAPI } from '#lib/query/media.ts';
import { auth } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import StartPage from './+page.svelte';
import NewPage from './new/+page.svelte';
import DesignPage from './[id]/+page.svelte';
import '../layout.css';

const { goto } = vi.hoisted(() => ({ goto: vi.fn(async (_url: string) => undefined) }));
// oxlint-disable-next-line anti-slop/no-module-mocking -- SvelteKit owns this module and offers no seam to inject navigation.
vi.mock('$app/navigation', () => ({
	goto,
	afterNavigate: vi.fn(),
	beforeNavigate: vi.fn(),
	onNavigate: vi.fn(),
	pushState: vi.fn(),
	replaceState: vi.fn()
}));

const square: ImageEditorPreset = {
	key: 'instagram-square',
	name: 'Instagram square',
	width_px: 1080,
	height_px: 1080,
	default_format: 'png',
	profiles: []
};

function template(id: string, builtIn: boolean): ImageEditorTemplate {
	// SAFETY: the gallery and the instantiate paths read only the fields set here.
	return {
		id,
		workspace_id: builtIn ? '' : 'ws',
		name: id,
		category: 'Quotes',
		built_in: builtIn,
		document: { ...blankImageEditorDocument(square), title: id }
	} as ImageEditorTemplate;
}

// SAFETY: these pages read only the id, edit access, plan and organization role.
const editable = {
	id: 'ws',
	can_edit: true,
	plan_required: false,
	organization_role: 'owner'
} as Workspace;

function open(component: typeof StartPage | typeof NewPage | typeof DesignPage) {
	return render(
		component,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

/** The local design the page opened, once it has. */
async function openedDesign() {
	await expect.poll(() => goto.mock.calls.length).toBe(1);
	const url = new URL(goto.mock.calls[0]![0], 'https://example.com');
	expect(url.pathname).toMatch(/^\/image-editor\/local_design_/);
	return { url, design: await loadGuestImageEditorDesign(url.pathname.split('/').at(-1)!) };
}

beforeEach(async () => {
	goto.mockClear();
	// Signing in again waits until the last test's person is off this device.
	await auth.setUser({
		...userProfileDefaults,
		id: 'editor',
		username: 'editor',
		email: 'editor@example.com',
		public_profile_enabled: false,
		is_admin: false,
		is_managed: false,
		has_password: true,
		legal_acceptance_required: false,
		email_verified: true,
		created_at: '2026-09-01T10:00:00Z'
	});
	vi.spyOn(workspaceCtx, 'initialize').mockResolvedValue();
	vi.spyOn(imageEditorQueryAPI, 'getConfig').mockResolvedValue({
		enabled: true,
		presets: [square],
		schema_version: 1,
		background_model_base_url: ''
	});
	vi.spyOn(imageEditorQueryAPI, 'listDesigns').mockResolvedValue({
		designs: [],
		total: 0,
		canEdit: true
	});
	vi.spyOn(imageEditorQueryAPI, 'listPublicTemplates').mockResolvedValue([
		template('Starter quote', true)
	]);
	vi.spyOn(imageEditorQueryAPI, 'listTemplates').mockResolvedValue([
		template('Starter quote', true),
		template('Team quote', false)
	]);
	vi.spyOn(client, 'GET').mockImplementation(
		vi.fn().mockResolvedValue({ data: {}, response: new Response() })
	);
});

afterEach(async () => {
	vi.restoreAllMocks();
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	auth.clearLocal();
	for (const design of await listGuestImageEditorDesigns(50))
		await deleteGuestImageEditorDesign(design.id);
});

const pages = [
	['/image-editor', StartPage],
	['/image-editor/new', NewPage]
] as const;
const blocks = [
	['needs a plan', { plan_required: true }, 'until this workspace has a plan'],
	['is read-only', { can_edit: false }, 'until you have edit access']
] as const;

describe.each(pages)('%s', (path, component) => {
	beforeEach(() => {
		vi.spyOn(page, 'url', 'get').mockReturnValue(new URL(`https://example.com${path}`));
	});

	describe.each(blocks)('in a workspace that %s', (_name, facts, notice) => {
		it.each([
			['New design', 'instagram-square'],
			['Instagram square', 'instagram-square'],
			['Starter quote', 'instagram-square'],
			['Team quote', 'instagram-square']
		])('starts %s on this device without asking the server', async (choice, presetKey) => {
			workspaceCtx.currentWorkspace = { ...editable, ...facts };
			const post = vi.spyOn(client, 'POST');
			const screen = await open(component);

			await expect.element(screen.getByText(notice)).toBeVisible();
			await screen.getByRole('button', { name: choice }).first().click();

			const { design } = await openedDesign();
			expect(design.document).toMatchObject({
				preset_key: presetKey,
				width_px: 1080,
				height_px: 1080
			});
			expect(post).not.toHaveBeenCalled();
		});
	});

	it('links owners to a plan, and leaves members without a dead end', async () => {
		workspaceCtx.currentWorkspace = { ...editable, plan_required: true };
		const screen = await open(component);
		const plan = screen.getByRole('link', { name: 'Choose a plan' });
		await expect
			.element(plan)
			.toHaveAttribute('href', `/checkout?redirect=${encodeURIComponent(path)}`);

		workspaceCtx.currentWorkspace = {
			...editable,
			plan_required: true,
			organization_role: 'member'
		};
		await expect.element(plan).not.toBeInTheDocument();
	});

	it.each([402, 403])('falls back to this device when the server answers %i', async (status) => {
		workspaceCtx.currentWorkspace = editable;
		const refresh = vi.spyOn(workspaceCtx, 'loadWorkspaces').mockResolvedValue(undefined);
		// SAFETY: creation reads only the error and the status.
		const post = vi.spyOn(client, 'POST').mockResolvedValue({
			data: undefined,
			error: { status, detail: 'Refused' },
			response: new Response(null, { status })
		} as never);
		const screen = await open(component);

		await screen.getByRole('button', { name: 'Starter quote' }).click();

		await openedDesign();
		expect(post).toHaveBeenCalledOnce();
		await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
		await expect.poll(() => refresh.mock.calls.length).toBe(1);
	});

	it('creates in the workspace when it has a plan and edit access', async () => {
		workspaceCtx.currentWorkspace = editable;
		// SAFETY: creation reads the identity and document of the accepted design.
		const post = vi.spyOn(client, 'POST').mockResolvedValue({
			data: { id: 'cloud-design', workspace_id: 'ws', document: blankImageEditorDocument(square) },
			response: new Response(null, { status: 201 })
		} as never);
		const screen = await open(component);

		await screen.getByRole('button', { name: 'Starter quote' }).click();

		await expect.poll(() => goto.mock.calls.length).toBe(1);
		expect(goto.mock.calls[0]![0]).toContain('/image-editor/cloud-design');
		expect(post).toHaveBeenCalledOnce();
		expect(await listGuestImageEditorDesigns(50)).toEqual([]);
	});
});

it('copies a library image to this device and keeps the requested action', async () => {
	workspaceCtx.currentWorkspace = { ...editable, can_edit: false };
	vi.spyOn(page, 'url', 'get').mockReturnValue(
		new URL(
			'https://example.com/image-editor/new?source_media=photo&source_name=photo.png&width=4&height=4&action=crop&return_token=token'
		)
	);
	const canvas = new OffscreenCanvas(4, 4);
	canvas.getContext('2d')!.fillRect(0, 0, 4, 4);
	const png = await canvas.convertToBlob({ type: 'image/png' });
	// SAFETY: the copy reads only the id and the name of the file.
	vi.spyOn(mediaQueryAPI, 'getMediaMetadata').mockResolvedValue({
		media: [{ id: 'photo', original_filename: 'photo.png' }]
	} as never);
	const realFetch = globalThis.fetch;
	vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
		String(input).endsWith('/media/photo')
			? Promise.resolve(new Response(png, { headers: { 'Content-Type': 'image/png' } }))
			: realFetch(input, init)
	);
	const post = vi.spyOn(client, 'POST');
	await open(NewPage);

	const { url, design } = await openedDesign();
	const mediaID = design.document.pages[0]?.layers[0]?.image?.media_id;
	expect(mediaID).toMatch(/^local_media_/);
	expect(url.searchParams.get('source_media')).toBe(mediaID);
	expect(url.searchParams.get('action')).toBe('crop');
	expect(url.searchParams.has('return_token')).toBe(false);
	expect(post).not.toHaveBeenCalled();
});

it('keeps a local design open and says why it cannot move into the workspace yet', async () => {
	const local = await createGuestImageEditorDesign(square, 'Local design');
	vi.spyOn(page, 'params', 'get').mockReturnValue({ id: local.id });
	vi.spyOn(page, 'url', 'get').mockReturnValue(
		new URL(`https://example.com/image-editor/${local.id}?import=1`)
	);
	workspaceCtx.currentWorkspace = { ...editable, plan_required: true };
	const post = vi.spyOn(client, 'POST');
	const screen = await open(DesignPage);

	await expect.element(screen.getByText('until this workspace has a plan')).toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: 'Choose a plan' }))
		.toHaveAttribute(
			'href',
			`/checkout?redirect=${encodeURIComponent(`/image-editor/${local.id}?import=1`)}`
		);
	await expect.element(screen.getByRole('application', { name: 'Design canvas' })).toBeVisible();
	expect(post).not.toHaveBeenCalled();
});
