import type { HandleClientError } from '@sveltejs/kit/hooks';

import { captureXMessagingCallback } from '#lib/auth/x-messaging.ts';

import { installMaintainerDiagnosticsCapture } from '#lib/diagnostics-report.ts';
import { installCryptoRandomUUID } from '#lib/crypto-random-uuid.ts';
import { installKeylessKeyFilter } from '#lib/keyless-keys.ts';
import { hasStartWriting } from '#lib/start-writing.ts';
import { configureProfiling } from '#lib/performance/profiling.ts';
import { getLocale, getTextDirection } from '#lib/paraglide/runtime.js';
import { m } from '#lib/paraglide/messages.js';
import { loadLanguage } from 'virtual:openpost-language';
import {
	captureClientException,
	captureIfUnrecovered,
	chunkFailureDiagnostics,
	createChunkRecovery,
	installGlobalErrorCapture
} from '@openpost/telemetry';

type ErrorCaptureInstaller = () => () => void;

function createAppChunkRecovery() {
	return createChunkRecovery({
		// Editors must never silently discard work: while the layout reports
		// unsaved changes, chunk failures fall back to the error boundary's
		// explicit retry instead of an automatic reload.
		canAutoReload: () =>
			typeof document === 'undefined' ||
			(document.documentElement.dataset.unsavedChanges !== '1' && !hasStartWriting()),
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

function installStartupFallback(): () => void {
	const onRejection = (event: PromiseRejectionEvent) => {
		if (appStarted) return;
		// The installed recovery listener already holds this error's decision.
		void chunkRecovery.recover(event.reason).then((decision) => {
			if (decision.kind === 'manual' && !appStarted) {
				window.openPostStartup.show(m.app_error_title(), m.common_retry());
			}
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
async function init() {
	captureXMessagingCallback();
	const locale = getLocale();
	document.documentElement.lang = locale;
	document.documentElement.dir = getTextDirection(locale);
	configureProfiling({ enabled: new URLSearchParams(location.search).get('profile') === '1' });
	installCryptoRandomUUID();
	// Before any other keyboard listener, so none of them sees a key event without a key.
	installKeylessKeyFilter();
	window.openPostStartup.disconnect();
	initializeClientErrors(() => installGlobalErrorCapture((error) => chunkRecovery.recover(error)));
	// Maintainer diagnostics ride a separate channel to the viewer's own
	// instance: uncaught failures arrive as normalized codes and locations,
	// never message text, and only when the instance switch is on and no
	// browser privacy signal refuses.
	installMaintainerDiagnosticsCapture();
	// Nothing renders before this, so no page appears in English first.
	await loadLanguage(locale);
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
	void captureIfUnrecovered(error, chunkRecovery.recover, (cause) =>
		captureClientException(cause, {
			error_boundary: 'sveltekit',
			status,
			...chunkFailureDiagnostics(cause)
		})
	);
};
