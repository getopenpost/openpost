import { afterEach, describe, expect, it, vi } from 'vitest';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import {
	cloudCreationBlock,
	CloudCreationDenied,
	CloudVideoProjectRepository
} from './project-repository';

describe('CloudVideoProjectRepository media reload', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('restores the project asset hash and supported server probe metadata', async () => {
		vi.stubGlobal('location', { origin: 'https://openpost.test' });
		const query = vi.spyOn(queryClient, 'query');
		query
			.mockResolvedValueOnce([
				{
					id: 'asset-1',
					project_id: 'project-1',
					workspace_id: 'workspace-1',
					media_id: 'media-1',
					stable_media_id: 'stable-media-1',
					original_filename: 'source.mp4',
					mime_type: 'video/mp4',
					size: 1_024,
					sha256: 'a'.repeat(64),
					status: 'ready',
					attention_reason: '',
					preparation: {},
					required: true,
					uploaded_by_user_id: 'user-1',
					device_id: 'device-1',
					created_at: '2026-09-20T00:00:00Z',
					updated_at: '2026-09-20T00:00:00Z'
				}
			])
			.mockResolvedValueOnce({
				media: [
					{
						id: 'media-1',
						workspace_id: 'workspace-1',
						mime_type: 'video/mp4',
						size: 1_024,
						original_filename: 'source.mp4',
						width: 1920,
						height: 1080,
						url: '/media/media-1',
						thumbnail_url: '/media/media-1/thumbnail',
						duration_ms: 2_500,
						frame_rate: 29.97,
						container_format: 'mp4',
						video_codec: 'avc',
						audio_codec: 'aac',
						bit_rate: 4_000_000
					}
				],
				total: 1
			});

		const repository = new CloudVideoProjectRepository<object>('workspace-1');

		await expect(repository.listMedia('project-1')).resolves.toEqual([
			expect.objectContaining({
				id: 'stable-media-1',
				remoteThumbnailUrl: '/media/media-1/thumbnail',
				contentHash: 'a'.repeat(64),
				duration: 2.5,
				width: 1920,
				height: 1080,
				fps: 29.97,
				codec: 'avc',
				audioCodec: 'aac',
				audioCodecSupported: true,
				bitrate: 3277
			})
		]);
	});

	it('deletes the server Project Asset that owns a cloud media source', async () => {
		const query = vi.spyOn(queryClient, 'query').mockResolvedValueOnce([
			{
				id: 'asset-1',
				project_id: 'project-1',
				workspace_id: 'workspace-1',
				media_id: 'media-1',
				stable_media_id: 'stable-media-1',
				original_filename: 'recording.webm',
				mime_type: 'video/webm',
				size: 1_024,
				sha256: '',
				status: 'ready',
				attention_reason: '',
				preparation: {},
				required: true,
				uploaded_by_user_id: 'user-1',
				device_id: 'device-1',
				created_at: '2026-09-20T00:00:00Z',
				updated_at: '2026-09-20T00:00:00Z'
			}
		]);
		// SAFETY: The mocked DELETE response only needs the generated client's success shape.
		const remove = vi.spyOn(client, 'DELETE').mockResolvedValue({
			data: undefined,
			error: undefined,
			response: new Response(null, { status: 200 })
		} as never);

		await new CloudVideoProjectRepository<object>('workspace-1').deleteAssetForMedia(
			'project-1',
			'stable-media-1'
		);

		expect(query).toHaveBeenCalledOnce();
		expect(remove).toHaveBeenCalledWith('/video-projects/{id}/assets/{asset_id}', {
			params: {
				path: { id: 'project-1', asset_id: 'asset-1' },
				query: { workspace_id: 'workspace-1' }
			}
		});
	});

	it('classifies cloud creation blocks and throws CloudCreationDenied on 402/403', async () => {
		// SAFETY: cloudCreationBlock only inspects id, can_edit, and plan_required on Workspace.
		const baseWorkspace = {
			id: 'ws-1',
			name: 'Studio',
			can_edit: true,
			plan_required: false
		} as Workspace;

		expect(cloudCreationBlock(null)).toBeUndefined();
		expect(cloudCreationBlock(baseWorkspace)).toBeUndefined();
		expect(cloudCreationBlock({ ...baseWorkspace, plan_required: true })).toBe('plan');
		expect(cloudCreationBlock({ ...baseWorkspace, can_edit: false })).toBe('access');
		expect(cloudCreationBlock(baseWorkspace, new CloudCreationDenied('ws-1', 'plan'))).toBe('plan');
		expect(
			cloudCreationBlock(baseWorkspace, new CloudCreationDenied('ws-other', 'plan'))
		).toBeUndefined();

		const post = vi.spyOn(client, 'POST');
		// SAFETY: The mocked POST response only needs the generated client's error/status shape.
		post.mockResolvedValueOnce({
			data: undefined,
			error: { detail: 'Plan required' },
			response: new Response(null, { status: 402 })
		} as never);
		await expect(
			new CloudVideoProjectRepository<object>('ws-1').createWithId('p1', 'Clip', { id: 'p1' })
		).rejects.toMatchObject({ name: 'CloudCreationDenied', workspaceId: 'ws-1', reason: 'plan' });

		// SAFETY: The mocked POST response only needs the generated client's error/status shape.
		post.mockResolvedValueOnce({
			data: undefined,
			error: { detail: 'Forbidden' },
			response: new Response(null, { status: 403 })
		} as never);
		await expect(
			new CloudVideoProjectRepository<object>('ws-1').createWithId('p2', 'Clip', { id: 'p2' })
		).rejects.toMatchObject({ name: 'CloudCreationDenied', workspaceId: 'ws-1', reason: 'access' });
	});
});
