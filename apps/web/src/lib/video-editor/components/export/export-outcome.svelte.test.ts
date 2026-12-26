import '../../../../routes/layout.css';
import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import type { ExportPreflightCheck } from '../../media/export-preflight';
import type { ExportReason } from '../../export/export-fixes';
import type { InstantPlan, InstantPlanKind } from '../../export/instant-plan';
import ExportPathBanner from './export-path-banner.svelte';
import ExportPreflightList from './export-preflight-list.svelte';
import type { ReasonContext } from './export-reasons';

const context: ReasonContext = {
	fps: 30,
	item: () => undefined,
	width: 1920,
	height: 1080,
	format: 'mp4'
};

function plan(kind: InstantPlanKind): InstantPlan {
	return {
		kind,
		format: 'mp4',
		parts: [],
		audioPlan: { mode: 'copy', reasons: [] },
		blockers: [],
		startFrame: 0,
		endFrame: 300,
		durationSeconds: 10,
		frameRate: 30,
		rotation: 0,
		subtitleMode: 'none',
		reencodedSeconds: kind === 'render' ? 10 : 0,
		estimatedBytes: 1_000_000
	};
}

const cuts: ExportReason = {
	kind: 'cuts',
	cuts: [
		{ itemId: 'a', edge: 'start', sourceSeconds: 1, deltaFrames: 3, deltaSeconds: 0.1 },
		{ itemId: 'b', edge: 'start', sourceSeconds: 5, deltaFrames: -3, deltaSeconds: -0.1 }
	],
	itemIds: ['a', 'b'],
	deltaSeconds: 0
};

test('an instant export states the outcome and nothing else', async () => {
	// `context` is also a mount option, so the props go under `props`.
	const screen = render(ExportPathBanner, {
		props: {
			plan: plan('instant'),
			pending: false,
			seconds: 0.4,
			reasons: [],
			context,
			onfix: vi.fn()
		}
	});
	await expect.element(screen.getByText('Instant export')).toBeVisible();
	await expect.element(screen.getByRole('button')).not.toBeInTheDocument();
});

test('a full render keeps its reasons behind Details and offers the plain fix', async () => {
	const onfix = vi.fn();
	const screen = render(ExportPathBanner, {
		props: {
			plan: plan('render'),
			pending: false,
			seconds: 12,
			reasons: [cuts],
			context,
			fixesReachInstant: true,
			onfix
		}
	});
	await expect.element(screen.getByText(/between keyframes/u)).not.toBeInTheDocument();

	await userEvent.click(screen.getByRole('button', { name: 'Details' }));
	await expect.element(screen.getByText(/between keyframes/u)).toBeVisible();

	await userEvent.click(screen.getByRole('button', { name: /Make it instant/u }));
	expect(onfix).toHaveBeenCalledWith(cuts, 0);
});

test('a splice refusal offers its one-click setting fix even when instant export is unavailable', async () => {
	const onfix = vi.fn();
	const draftRefusal: ExportReason = {
		kind: 'splice',
		refusal: { code: 'draft-quality', itemIds: [], fix: { kind: 'use-standard-quality' } }
	};
	const screen = render(ExportPathBanner, {
		props: {
			plan: plan('render'),
			pending: false,
			seconds: 10,
			reasons: [draftRefusal],
			context,
			fixesReachInstant: false,
			onfix
		}
	});
	await userEvent.click(screen.getByRole('button', { name: 'Details' }));
	const fixButton = screen.getByRole('button', { name: 'Use Standard' });
	await expect.element(fixButton).toBeVisible();
	await userEvent.click(fixButton);
	expect(onfix).toHaveBeenCalledWith(draftRefusal, 0);
});

test('export checks show only problems', async () => {
	const passing: ExportPreflightCheck[] = [
		{ id: 'export-range-ready', severity: 'ok', frames: 300, seconds: 10 },
		{ id: 'media-ready', severity: 'ok', count: 1 },
		{ id: 'video-codec-supported', severity: 'ok' },
		{ id: 'worker-render', severity: 'ok' },
		{ id: 'video-codec-fallback', severity: 'warning', fromCodec: 'HEVC', toCodec: 'AVC' }
	];
	const props = { codec: 'avc', audioCodec: null, format: 'mp4', fps: 30 };
	const quiet = render(ExportPreflightList, { ...props, checks: passing });
	await expect.element(quiet.getByRole('list')).not.toBeInTheDocument();
	quiet.unmount();

	const failing = render(ExportPreflightList, {
		...props,
		checks: [...passing, { id: 'missing-media', severity: 'error', count: 2 }]
	});
	await expect.element(failing.getByRole('listitem')).toHaveTextContent(/2/u);
});
