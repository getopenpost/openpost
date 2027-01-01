import { afterEach, describe, expect, it, vi } from 'vitest';
import { client, type Workspace } from '#lib/api/client.ts';
import {
	createImageEditorDesign,
	duplicateImageEditorDesign,
	instantiateImageEditorTemplate
} from '#lib/image-editor/api.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { CloudVideoProjectRepository } from '#lib/video-editor/cloud/project-repository.ts';
import { cloudCreationBlock, CloudCreationDenied, refreshAfterDenial } from './cloud-creation';

// SAFETY: cloud creation reads only the id, edit access and plan of a workspace.
const editable = { id: 'ws-1', can_edit: true, plan_required: false } as Workspace;

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	vi.restoreAllMocks();
});

describe('cloudCreationBlock', () => {
	it('blocks a workspace without a plan or edit access, and nothing else', () => {
		expect(cloudCreationBlock(null)).toBeUndefined();
		expect(cloudCreationBlock(editable)).toBeUndefined();
		expect(cloudCreationBlock({ ...editable, plan_required: true })).toBe('plan');
		expect(cloudCreationBlock({ ...editable, can_edit: false })).toBe('access');
	});

	it('remembers a refusal for that workspace until the workspace explains itself', () => {
		expect(cloudCreationBlock(editable, new CloudCreationDenied('ws-1', 'plan'))).toBe('plan');
		expect(cloudCreationBlock(editable, new CloudCreationDenied('ws-2', 'plan'))).toBeUndefined();
		// The image routes answer 403 for a missing plan too.
		expect(
			cloudCreationBlock(
				{ ...editable, plan_required: true },
				new CloudCreationDenied('ws-1', 'access')
			)
		).toBe('plan');
	});
});

const creations = [
	['a design', () => createImageEditorDesign('ws-1', { preset_key: 'instagram-square' })],
	['a design from a template', () => instantiateImageEditorTemplate('builtin-quote-card', 'ws-1')],
	['a copy of a design', () => duplicateImageEditorDesign('ws-1', 'design-1')],
	[
		'a video project',
		() => new CloudVideoProjectRepository<object>('ws-1').createWithId('p1', 'Clip', { id: 'p1' })
	]
] as const;

describe.each(creations)('creating %s', (_name, create) => {
	it.each([
		['plan', { plan_required: true }],
		['access', { can_edit: false }]
	] as const)('sends nothing when the workspace is blocked by %s', async (reason, facts) => {
		workspaceCtx.currentWorkspace = { ...editable, ...facts };
		const post = vi.spyOn(client, 'POST');

		await expect(create()).rejects.toMatchObject({
			name: 'CloudCreationDenied',
			workspaceId: 'ws-1',
			reason
		});
		expect(post).not.toHaveBeenCalled();
	});

	it.each([
		[402, 'plan'],
		[403, 'access']
	] as const)('reads a %i answer as a refusal', async (status, reason) => {
		workspaceCtx.currentWorkspace = editable;
		// SAFETY: the callers read only the error and the status.
		const post = vi.spyOn(client, 'POST').mockResolvedValue({
			data: undefined,
			error: { status, detail: 'Refused' },
			response: new Response(null, { status })
		} as never);

		await expect(create()).rejects.toMatchObject({ name: 'CloudCreationDenied', reason });
		expect(post).toHaveBeenCalledOnce();
	});

	it('keeps other failures', async () => {
		workspaceCtx.currentWorkspace = editable;
		// SAFETY: the callers read only the error and the status.
		vi.spyOn(client, 'POST').mockResolvedValue({
			data: undefined,
			error: { status: 500, detail: 'Broken' },
			response: new Response(null, { status: 500 })
		} as never);

		const failure = await create().catch((cause: unknown) => cause);
		expect(failure).toBeInstanceOf(Error);
		expect(failure).not.toBeInstanceOf(CloudCreationDenied);
	});
});

it('reads the workspace again only when it did not know about the refusal', () => {
	const load = vi.spyOn(workspaceCtx, 'loadWorkspaces').mockResolvedValue(undefined);
	workspaceCtx.currentWorkspace = { ...editable, plan_required: true };
	refreshAfterDenial(new CloudCreationDenied('ws-1', 'plan'));
	refreshAfterDenial(undefined);
	expect(load).not.toHaveBeenCalled();

	workspaceCtx.currentWorkspace = editable;
	refreshAfterDenial(new CloudCreationDenied('ws-1', 'access'));
	expect(load).toHaveBeenCalledOnce();
});
