/**
 * Shared constants and renderer version for background render-ahead and the OPFS piece store.
 *
 * Bump `RENDER_AHEAD_VERSION` whenever compositing, text rasterization, colour handling,
 * splicing, audio mixing, or packet encoding changes in a way that alters output pixels or bytes.
 * SvelteKit's build `version` is also included in every key and manifest so app updates purge
 * older builds' pieces automatically even if the manual constant is not bumped.
 */
import { version as svelteKitBuildVersion } from '$app/env';

export const RENDER_AHEAD_VERSION = 1;

/** Current app build version from SvelteKit (`$app/env`), invalidating pieces across deploys. */
export const RENDER_AHEAD_APP_VERSION: string = svelteKitBuildVersion || 'dev';

/** Maximum encoded piece bytes allowed to wait in RAM for OPFS disk writes before skipping saves. */
export const RENDER_AHEAD_MAX_PENDING_WRITE_BYTES = 64 * 1024 * 1024; // 64 MiB

/** Idle time after the last edit, scrub, play, or interaction before render-ahead begins. */
export const RENDER_AHEAD_QUIET_MS = 2_000;

/** OPFS root directory for encoded render-ahead pieces (always browser storage, never user folders). */
export const RENDER_AHEAD_OPFS_ROOT = 'openpost-render-ahead-v1';

/** Hard ceiling for stored pieces across all projects on one device. */
export const RENDER_AHEAD_MAX_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB

/** Share of available browser storage quota render-ahead may occupy. */
export const RENDER_AHEAD_QUOTA_SHARE = 0.1;

/** Minimum free storage required before background render-ahead runs. */
export const RENDER_AHEAD_MIN_FREE_BYTES = 512 * 1024 * 1024; // 512 MiB

/** Minimum usable budget before background render-ahead runs. */
export const RENDER_AHEAD_MIN_BUDGET_BYTES = 64 * 1024 * 1024; // 64 MiB

/** Stop background render-ahead when disk usage exceeds this share of quota. */
export const RENDER_AHEAD_MAX_QUOTA_USAGE_RATIO = 0.9;

/** Minimum battery charge level when discharging. */
export const RENDER_AHEAD_MIN_BATTERY_LEVEL = 0.3;

/** Machines with this many logical cores or fewer skip idle render-ahead. */
export const RENDER_AHEAD_MIN_CORES = 5;

/** Scope identifier for projects stored in a local folder (kept in browser OPFS, never in the folder). */
export const LOCAL_RENDER_AHEAD_SCOPE = 'local';

export function renderAheadScopeForWorkspace(workspaceId: string | null | undefined): string {
	const trimmed = workspaceId?.trim();
	return trimmed ? `cloud:${trimmed}` : LOCAL_RENDER_AHEAD_SCOPE;
}
