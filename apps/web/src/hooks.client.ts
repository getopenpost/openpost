import type { HandleClientError } from '@sveltejs/kit/hooks';

/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- SvelteKit delivers untyped errors to this boundary; the helpers below narrow them before use. */
import { captureXMessagingCallback } from '#lib/auth/x-messaging.ts';

import { installMaintainerDiagnosticsCapture } from '#lib/diagnostics-report.ts';
import { installCryptoRandomUUID } from '#lib/crypto-random-uuid.ts';
import { configureProfiling } from '#lib/performance/profiling.ts';
import { getLocale, getTextDirection } from '#lib/paraglide/runtime.js';
import { m } from '#lib/paraglide/messages.js';
import {
	captureClientException,
	createChunkRecovery,
	extractFirstPartyAssetPath,
	installGlobalErrorCapture,
	isChunkLoadError,
	isUnsupportedBrowserError
} from '@openpost/telemetry';

type ErrorCaptureInstaller = () => () => void;

function createAppChunkRecovery() {
	return createChunkRecovery({
		// Editors must never silently discard work: while the layout reports
		// unsaved changes, chunk failures fall back to the error boundary's
		// explicit retry instead of an automatic reload.
		canAutoReload: () =>
			typeof document === 'undefined' || document.documentElement.dataset.unsavedChanges !== '1',
		scheduleReload: (delayMs) => {
			window.setTimeout(() => {
				const doReload = () => window.location.reload();
				if (!('caches' in window)) {
					doReload();
					return;
				}
				void window.caches
					.keys()
					.then((keys) =>
						Promise.all(
							keys
								.filter((key) => key.startsWith('openpost-pages-'))
								.map((key) => window.caches.delete(key))
						)
					)
					.then(doReload, doReload);
			}, delayMs);
		}
	});
}

let chunkRecovery = createAppChunkRecovery();
let uninstallChunkRecovery: (() => void) | null = null;
let uninstallErrorCapture: (() => void) | null = null;
let uninstallStartupFallback: (() => void) | null = null;
let appStarted = false;

/**
 * SvelteKit 3 imports the root layout and error page before it renders
 * anything, outside its own error handling. When that import keeps failing
 * and recovery stops reloading, the page would stay blank, so show a static
 * error with a reload instead.
 */
function renderStartupFailure() {
	const main = document.createElement('main');
	main.dataset.testid = 'app-startup-error';
	main.style.cssText =
		'min-height:100dvh;display:grid;place-content:center;gap:1rem;padding:1.5rem;text-align:center;font-family:system-ui,sans-serif';
	const heading = document.createElement('h1');
	heading.textContent = m.app_error_title();
	heading.style.cssText = 'margin:0;font-size:1.25rem;font-weight:600';
	const retry = document.createElement('button');
	retry.type = 'button';
	retry.textContent = m.common_retry();
	retry.style.cssText =
		'justify-self:center;padding:0.5rem 1rem;border:1px solid currentColor;border-radius:0.5rem;background:none;color:inherit;font:inherit;cursor:pointer';
	retry.addEventListener('click', () => window.location.reload());
	main.append(heading, retry);
	document.body.replaceChildren(main);
	heading.tabIndex = -1;
	heading.focus();
}

function installStartupFallback(): () => void {
	const onRejection = (event: PromiseRejectionEvent) => {
		if (appStarted) return;
		// The installed recovery listener already holds this error's decision.
		void chunkRecovery.recover(event.reason).then((decision) => {
			if (decision.kind === 'manual' && !appStarted) renderStartupFailure();
		});
	};
	window.addEventListener('unhandledrejection', onRejection);
	return () => window.removeEventListener('unhandledrejection', onRejection);
}

export function initializeClientErrors(installErrorCapture: ErrorCaptureInstaller) {
	uninstallChunkRecovery?.();
	uninstallErrorCapture?.();
	uninstallStartupFallback?.();
	// A fresh controller per initialization keeps single-flight state scoped
	// to its listeners; the persisted attempt budget still carries over.
	chunkRecovery = createAppChunkRecovery();
	uninstallChunkRecovery = chunkRecovery.install();
	uninstallStartupFallback = installStartupFallback();
	uninstallErrorCapture = installErrorCapture();
}

export function markHealthyNavigation() {
	appStarted = true;
	chunkRecovery.markHealthyNavigation();
}

/**
 * Chunk load failures have two distinct causes that look identical in the
 * browser:
 *
 * 1. **Stale deployment** - old Vite chunk hashes are no longer on the server.
 *    Any dynamic `import()` fails (Chrome: "Failed to fetch dynamically imported
 *    module", Firefox: "error loading dynamically imported module").
 * 2. **Dev race (F-007)** - on the first `vite dev` load the browser requests a
 *    generated SvelteKit client node (/_app/immutable/nodes/… or
 *    .svelte-kit/generated/…) before Vite has finished transforming it. Vite
 *    returns a temporary 500 / transform error and the import rejects with the
 *    same message plus a URL suffix, or with "Importing a module script failed".
 *
 * Recovery is evidence-based and shared with the marketing site: the failure
 * is probed (missing asset means deployment skew, a served asset means a
 * transient failure worth one bounded retry) and automatic reloads are bounded
 * per asset and overall, with no time-window reset. Offline, same-build, and
 * unclassified failures keep the error boundary's explicit retry. Rejected
 * imports stay rejected so SvelteKit can render its boundary while recovery
 * is pending. Service-worker updates wait for open windows to close, so an
 * update cannot interrupt an edit or export.
 */
interface ChunkFailureDiagnostics {
	chunk_asset?: string;
	unsupported_browser?: string;
}

function chunkDiagnostics(error: Error | string): ChunkFailureDiagnostics {
	if (!isChunkLoadError(error)) return {};
	const message = typeof error === 'string' ? error : error.message;
	const diagnostics: ChunkFailureDiagnostics = {};
	const asset = extractFirstPartyAssetPath(message);
	if (asset) diagnostics.chunk_asset = asset;
	if (isUnsupportedBrowserError(error)) diagnostics.unsupported_browser = 'true';
	return diagnostics;
}

function diagnosticsFor(error: unknown): ChunkFailureDiagnostics {
	if (error instanceof Error || typeof error === 'string') return chunkDiagnostics(error);
	return {};
}

async function init() {
	captureXMessagingCallback();
	const locale = getLocale();
	document.documentElement.lang = locale;
	document.documentElement.dir = getTextDirection(locale);
	configureProfiling({ enabled: new URLSearchParams(location.search).get('profile') === '1' });
	installCryptoRandomUUID();
	initializeClientErrors(installGlobalErrorCapture);
	// Maintainer diagnostics ride a separate channel to the viewer's own
	// instance: uncaught failures arrive as normalized codes and locations,
	// never message text, and only when the instance switch is on and no
	// browser privacy signal refuses.
	installMaintainerDiagnosticsCapture();
	if (import.meta.env.DEV && new URLSearchParams(location.search).get('renderScan') === '1') {
		void import('#lib/performance/render-scan.ts');
	}
}

export { init };

export const handleError: HandleClientError = ({ kind, error }) => {
	// SvelteKit 3 also reports expected `error(...)` results here. Only
	// unexpected failures are captured, and a missing route is not one.
	if (kind === 'app') return;
	const status = kind === 'framework' ? error.status : 500;
	if (status === 404) return;
	// Route boundary-only failures (for example a rejected route import that
	// never reaches a global listener) through the same bounded recovery.
	void chunkRecovery.recover(error);
	captureClientException(error, { error_boundary: 'sveltekit', status, ...diagnosticsFor(error) });
};
