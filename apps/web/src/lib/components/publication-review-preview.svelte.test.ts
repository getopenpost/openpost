import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { openPostQueryKeys } from '@openpost/query-catalog';
import type { SocialAccount } from '$lib/api/client';
import type { components } from '$lib/api/types';
import { m } from '$lib/paraglide/messages';
import { queryClient } from '$lib/query/client';
import PublicationReviewPreview from './publication-review-preview.svelte';
import PublicationReviewPreviewDialog from './publication-review-preview.fixture.svelte';

type Publication = components['schemas']['PublicationResponse'];

const account: SocialAccount = {
	id: 'account-1',
	slug: 'openpost',
	platform: 'x',
	account_id: 'provider-1',
	account_username: 'openpost',
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	grant_destination_count: 1,
	shared_grant: false,
	messaging_supported: false,
	messages_enabled: false,
	thread_replies_supported: true
};

type Media = components['schemas']['MediaSummary'];

function media(id: string, mimeType: string): Media {
	return {
		id,
		mime_type: mimeType,
		alt_text: `Media ${id}`,
		width: 1920,
		height: 1080,
		analysis_status: 'ready',
		aspect_ratio: '16:9',
		dominant_type: mimeType.split('/')[0],
		duration_ms: 12000,
		frame_rate: 24,
		original_filename: `${id}.bin`,
		public_url_ready: false,
		public_url_status: 0,
		size: 1024,
		url: `/media/${id}`
	};
}

function snapshot(items: Media[]): Publication {
	return {
		content_profile: '',
		created_at: '2026-11-30T09:00:00Z',
		created_by: 'user-1',
		creation_preset: '',
		creation_source: 'web',
		id: 'publication-1',
		intent: 'single',
		media: [],
		metadata: {},
		random_delay_inherited: false,
		random_delay_minutes: 0,
		repost_override: { mode: 'inherit' },
		revision: 1,
		segments: [],
		source_text: 'Launch day',
		status: 'draft',
		title: 'Launch',
		updated_at: '2026-11-30T09:00:00Z',
		workspace_id: 'workspace-1',
		scheduled_at: '2026-12-01T09:00:00Z',
		renditions: [
			{
				id: 'rendition-1',
				publication_id: 'publication-1',
				platform: 'x',
				output_profile: 'x.post',
				profile: '',
				social_account_id: account.id,
				target_key: account.id,
				status: 'draft',
				format_locked: false,
				error_retryable: false,
				body: 'Launch day',
				title: '',
				description: '',
				settings: {},
				media: [],
				segments: [
					{
						id: 'segment-1',
						publication_segment_id: 'source-segment-1',
						position: 0,
						status: 'draft',
						error_retryable: false,
						body: 'Launch day',
						title: '',
						description: '',
						settings: {},
						media_inherited: false,
						media: items,
						output_media: items
					}
				]
			}
		]
	};
}

// Chromium for arm64 cannot decode H.264, and decoding is not under test: model
// the media element's play state and record what the review dialog asks of it.
const paused = new WeakMap<HTMLMediaElement, boolean>();
const played: HTMLMediaElement[] = [];
const stopped: HTMLMediaElement[] = [];

beforeEach(() => {
	played.length = 0;
	stopped.length = 0;
	queryClient.clear();
	queryClient.setQueryData(openPostQueryKeys.capabilities(), { capabilities: [] });
	vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(
		function (this: HTMLMediaElement) {
			played.push(this);
			paused.set(this, false);
			this.dispatchEvent(new Event('play'));
			return Promise.resolve();
		}
	);
	vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(
		function (this: HTMLMediaElement) {
			stopped.push(this);
			if (paused.get(this) === false) {
				paused.set(this, true);
				this.dispatchEvent(new Event('pause'));
			}
		}
	);
	vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(
		function (this: HTMLMediaElement) {
			return paused.get(this) ?? true;
		}
	);
});

afterEach(() => vi.restoreAllMocks());

const wrapperOptions = { wrapper: QueryClientProvider, wrapperProps: { client: queryClient } };

function mount(publication: Publication) {
	return render(PublicationReviewPreview, { publication, accounts: [account] }, wrapperOptions);
}

function mountInDialog(publication: Publication) {
	return render(
		PublicationReviewPreviewDialog,
		{ publication, accounts: [account] },
		wrapperOptions
	);
}

describe('review preview video playback', () => {
	it('lets a reviewer play and pause a video with the localized labels', async () => {
		const screen = await mount(snapshot([media('clip', 'video/mp4')]));
		const play = screen.getByRole('button', { name: m.review_video_play() });
		await expect.element(play).toBeVisible();
		expect(played).toHaveLength(0);
		await play.click();
		expect(played).toHaveLength(1);
		await screen.getByRole('button', { name: m.review_video_pause() }).click();
		await expect.element(screen.getByRole('button', { name: m.review_video_play() })).toBeVisible();
	});

	it('shows the localized error when the browser refuses to play', async () => {
		vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(
			new DOMException('blocked', 'NotAllowedError')
		);
		const screen = await mount(snapshot([media('clip', 'video/mp4')]));
		await screen.getByRole('button', { name: m.review_video_play() }).click();
		await expect.element(screen.getByRole('alert')).toHaveTextContent(m.review_video_error());
	});

	it('offers no playback control for an image-only post', async () => {
		const screen = await mount(snapshot([media('photo', 'image/jpeg')]));
		await expect.element(screen.getByRole('img', { name: 'Media photo' })).toBeVisible();
		await expect
			.element(screen.getByRole('button', { name: m.review_video_play() }))
			.not.toBeInTheDocument();
	});

	it('stops the video when the review dialog closes', async () => {
		const screen = await mountInDialog(snapshot([media('clip', 'video/mp4')]));
		await screen.getByRole('button', { name: m.review_video_play() }).click();
		await expect
			.element(screen.getByRole('button', { name: m.review_video_pause() }))
			.toBeVisible();
		const [video] = played;
		await screen.rerender({ open: false });
		await expect
			.element(screen.getByRole('button', { name: m.review_video_pause() }))
			.not.toBeInTheDocument();
		expect(stopped).toContain(video);
		expect(video.paused).toBe(true);
	});
});
