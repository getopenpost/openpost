import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import { createBlankProject } from '../project/defaults';
import { CloudVideoProjectRepository } from '../cloud/project-repository';
import CloudProjectHistory from './cloud-project-history.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	queryClient.clear();
	vi.restoreAllMocks();
});

it.each([320, 390, 1100])(
	'pages metadata and requests only the open comparison at %i px',
	async (width) => {
		await page.viewport(width, 820);
		const root = document.documentElement;
		const previous = {
			dir: root.dir,
			fontSize: root.style.fontSize,
			dark: root.classList.contains('dark')
		};
		root.classList.toggle('dark', width === 390);
		if (width === 320) {
			root.dir = 'rtl';
			root.style.fontSize = '20px';
		}
		try {
			const created_at = '2026-09-10T12:00:00Z';
			const history = '/video-projects/{id}/revisions';
			const branches = '/video-projects/{id}/conflicts';
			const reads: string[] = [];
			const get = vi.spyOn(client, 'GET').mockImplementation(async (path, ...request) => {
				reads.push(path);
				const params = JSON.stringify(request);
				const response = new Response();
				let data: unknown;
				if (path === history) {
					if (params.includes('"cursor":"older"'))
						data = [{ revision: 3, created_at, checkpoint_names: ['Approved'] }];
					else {
						response.headers.set('X-Next-Cursor', 'older');
						data = [{ revision: 4, created_at }];
					}
				} else if (path === branches) {
					data = [{ id: 'branch', created_at, device_id: 'another-browser', head_revision: 4 }];
				} else if (path === history + '/{revision}') {
					data = {
						document: {
							name: params.includes('"revision":3') ? 'Earlier cut' : 'Head cut',
							metadata: { width: 1080, height: 1920, fps: 30 }
						}
					};
				} else {
					return { error: { detail: 'Gone' }, response: new Response(null, { status: 404 }) };
				}
				// SAFETY: Each fixture supplies the fields used for its own request.
				return { data, response } as never;
			});
			const post = vi.spyOn(client, 'POST').mockRejectedValue(new Error('Unexpected write'));
			await render(CloudProjectHistory, {
				open: true,
				projectId: 'cut',
				workspaceId: 'studio',
				onreload: vi.fn()
			});
			const more = page.getByRole('button', { name: m.common_load_more() });
			await expect.element(more).toBeVisible();
			await page.screenshot({ path: '__screenshots__/history/before-' + width + '.png' });
			await more.click();
			await expect.element(page.getByText('Approved')).toBeVisible();
			expect(reads).toEqual([history, branches, history]);
			await page
				.getByRole('listitem')
				.last()
				.getByRole('button', { name: m.common_details() })
				.click();
			await expect.element(page.getByText('Earlier cut')).toBeVisible();
			expect(get).toHaveBeenCalledTimes(5);
			const scrollArea = page
				.getByRole('region', { name: m.common_version_history() })
				.element().parentElement!;
			expect(scrollArea.scrollWidth).toBeLessThanOrEqual(scrollArea.clientWidth);
			await page.screenshot({ path: '__screenshots__/history/after-' + width + '.png' });
			const canvas = page.getByText('1080 × 1920').element();
			expect(getComputedStyle(canvas).direction).toBe('ltr');
			const title = page.getByText('Earlier cut').element().getBoundingClientRect();
			expect(title.bottom).toBeLessThanOrEqual(scrollArea.getBoundingClientRect().bottom);
			expect(get).toHaveBeenCalledWith(
				history + '/{revision}',
				expect.objectContaining({
					params: { path: { id: 'cut', revision: 4 }, query: { workspace_id: 'studio' } }
				})
			);
			await page.getByRole('button', { name: m.video_editor_conflict_save_copy() }).click();
			await expect.element(page.getByText(m.video_editor_restore_failed())).toBeVisible();
			expect(get).toHaveBeenLastCalledWith(
				branches + '/{conflict_id}',
				expect.objectContaining({
					params: { path: { id: 'cut', conflict_id: 'branch' }, query: { workspace_id: 'studio' } }
				})
			);
			expect(post).not.toHaveBeenCalled();
		} finally {
			root.dir = previous.dir;
			root.style.fontSize = previous.fontSize;
			root.classList.toggle('dark', previous.dark);
		}
	}
);

it.each([200, 404])(
	'saves a refused local edit as a copy when the source returns %i',
	async (status) => {
		const draft = createBlankProject('Local timeline');
		const reload = vi.fn().mockResolvedValue(undefined);
		const repo = CloudVideoProjectRepository.prototype;
		vi.spyOn(repo, 'listRevisions').mockResolvedValue({ items: [], nextCursor: '' });
		vi.spyOn(repo, 'listConflicts').mockResolvedValue({ items: [], nextCursor: '' });
		const post = vi.spyOn(client, 'POST');
		if (status === 404) {
			// SAFETY: A deleted source cannot supply its media links.
			post.mockResolvedValueOnce({ error: {}, response: new Response(null, { status }) } as never);
		}
		// SAFETY: Only the id and document of the copy are used by the dialog.
		post.mockResolvedValueOnce({
			data: { id: 'copy', document: draft },
			response: new Response()
		} as never);
		const resolve = vi.spyOn(repo, 'resolveConflict');
		await render(CloudProjectHistory, {
			open: true,
			projectId: 'source',
			workspaceId: 'studio',
			localCopy: draft,
			onreload: reload
		});
		await page.getByRole('button', { name: m.video_editor_conflict_save_copy() }).click();
		await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(status === 404 ? 2 : 1));
		await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
		expect(post).toHaveBeenNthCalledWith(1, '/video-projects', {
			body: expect.objectContaining({ source_project_id: 'source' })
		});
		expect(post).toHaveBeenLastCalledWith('/video-projects', {
			body: expect.objectContaining({
				source_project_id: status === 404 ? undefined : 'source',
				document: expect.objectContaining({
					metadata: draft.metadata,
					timeline: expect.objectContaining({
						tracks: draft.timeline?.tracks,
						items: draft.timeline?.items
					})
				})
			})
		});
		expect(resolve).not.toHaveBeenCalled();
	}
);
