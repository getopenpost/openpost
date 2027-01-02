import { untrack } from 'svelte';
import { page } from '$app/state';
import { isNotAFailure } from '@openpost/telemetry';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';

export type BrowserFailureKind = 'error' | 'unhandledrejection';
type BrowserErrorKind = NonNullable<
	components['schemas']['SubmitDiagnosticsInputBody']['error_kind']
>;

export interface NormalizedBrowserFailure {
	code: components['schemas']['SubmitDiagnosticsInputBody']['error_code'];
	location: string;
	errorKind?: BrowserErrorKind;
	/** Pattern of the page it happened on, when the location is a script. */
	route?: string;
	frames?: components['schemas']['SubmitDiagnosticsInputBody']['frames'];
}

export interface BrowserDiagnosticsGate {
	doNotTrack: string | null | undefined;
	globalPrivacyControl: boolean | undefined;
	configEnabled: boolean;
}

export interface MaintainerDiagnosticsTransport {
	postReport(body: {
		surface: 'browser';
		operation: string;
		error_code: NormalizedBrowserFailure['code'];
		error_kind?: BrowserErrorKind;
		route?: string;
		frames?: NormalizedBrowserFailure['frames'];
	}): Promise<void>;
}

export const MAX_BROWSER_DIAGNOSTICS_PER_SESSION = 10;

// Chunk-load failures are deployment skew with their own bounded recovery;
// they must not become maintainer bug reports.
const CHUNK_LOAD_SIGNALS = [
	'Failed to fetch dynamically imported module',
	// Firefox wording for the same stale-deployment failure.
	'error loading dynamically imported module',
	'Importing a module script failed',
	'Loading chunk',
	'Loading CSS chunk'
];

const browserErrorKinds = new Map<string, BrowserErrorKind>([
	['TypeError', 'type_error'],
	['ReferenceError', 'reference_error'],
	['RangeError', 'range_error'],
	['SyntaxError', 'syntax_error'],
	['QuotaExceededError', 'quota_exceeded'],
	['SecurityError', 'security_error'],
	['NotSupportedError', 'not_supported'],
	['InvalidStateError', 'invalid_state'],
	['AbortError', 'abort_error'],
	['NetworkError', 'network_error']
]);

// The place that failed and the three calls that led there.
const reportedFrames = 4;
const maxStackLines = 200;

// Free-form messages stay local because they can contain authored content,
// URLs and tokens. Only known types and compiled application callsites leave.
export function normalizeBrowserFailure(
	kind: BrowserFailureKind,
	name: string,
	message: string,
	stack: string | undefined,
	routePath: string,
	appOrigin?: string,
	frameworkModule?: string
): NormalizedBrowserFailure | null {
	const text = `${name} ${message}`;
	if (CHUNK_LOAD_SIGNALS.some((signal) => text.includes(signal))) return null;
	if (isForeignStack(stack, appOrigin)) return null;
	const frames = usefulFrames(parseFirstPartyFrames(stack, appOrigin), frameworkModule);
	const first = frames[0];
	const route = safeOperation(routePath);
	let location = first ? `${first.module}:${first.line}` : route;
	if (first?.column) location += `:${first.column}`;
	if (!location) return null;
	const failure: NormalizedBrowserFailure = {
		code: kind === 'unhandledrejection' ? 'browser_unhandled_rejection' : 'browser_uncaught',
		location,
		errorKind: browserErrorKinds.get(name)
	};
	if (frames.length) {
		failure.frames = frames;
		if (route && route !== UNKNOWN_ROUTE) failure.route = route;
	}
	return failure;
}

export interface BrowserFailureSource {
	name: string;
	message: string;
	stack: string | undefined;
}

/**
 * What an `error` event says about a failure, or null when nothing failed. Only
 * a thrown error has a stack. For anything else the browser still says where,
 * and an error made here would name this file instead.
 */
export function failureFromErrorEvent(
	event: Pick<ErrorEvent, 'error' | 'message' | 'filename' | 'lineno' | 'colno'>
): BrowserFailureSource | null {
	if (isNotAFailure(event.error ?? event.message)) return null;
	return (
		sourceOf(event.error) ?? {
			name: '',
			message: event.message,
			stack: event.filename ? `at ${event.filename}:${event.lineno}:${event.colno}` : undefined
		}
	);
}

/** The same for a promise nobody handled. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- A promise can be rejected with anything.
export function failureFromRejection(reason: unknown): BrowserFailureSource | null {
	if (isNotAFailure(reason)) return null;
	return sourceOf(reason) ?? { name: '', message: '', stack: undefined };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Thrown values are untyped.
function sourceOf(error: unknown): BrowserFailureSource | null {
	if (!(error instanceof Error) && !(error instanceof DOMException)) return null;
	return { name: error.name, message: error.message, stack: error.stack };
}

// maintainerDiagnosticsAllowed is the browser-side reporting gate. Browser
// privacy signals always win: Do Not Track or Global Privacy Control forces
// the channel off regardless of the instance switch.
export function maintainerDiagnosticsAllowed(gate: BrowserDiagnosticsGate): boolean {
	if (gate.doNotTrack === '1' || gate.doNotTrack === 'yes') return false;
	if (gate.globalPrivacyControl === true) return false;
	return gate.configEnabled === true;
}

const reportedKeys = new Set<string>();

// maybeReportBrowserFailure sends one normalized failure per session key
// (code + kind + location) with a small session cap, so a render loop cannot flood
// the instance. A send is attempted at most once per key; transport failures
// stay silent and never surface in the UI.
export async function maybeReportBrowserFailure(
	failure: NormalizedBrowserFailure,
	transport: MaintainerDiagnosticsTransport,
	seen: Set<string> = reportedKeys
): Promise<boolean> {
	const key = `${failure.code}|${failure.errorKind ?? ''}|${failure.location}`;
	if (seen.has(key) || seen.size >= MAX_BROWSER_DIAGNOSTICS_PER_SESSION) {
		return false;
	}
	seen.add(key);
	try {
		const body: Parameters<MaintainerDiagnosticsTransport['postReport']>[0] = {
			surface: 'browser',
			operation: failure.location,
			error_code: failure.code
		};
		if (failure.errorKind) body.error_kind = failure.errorKind;
		if (failure.route) body.route = failure.route;
		if (failure.frames?.length) body.frames = failure.frames;
		await transport.postReport(body);
		return true;
	} catch {
		return false;
	}
}

function parseFirstPartyFrames(
	stack: string | undefined,
	appOrigin: string | undefined
): NonNullable<NormalizedBrowserFailure['frames']> {
	if (typeof stack !== 'string') return [];
	const frames: NonNullable<NormalizedBrowserFailure['frames']> = [];
	for (const line of stackLines(stack)) {
		const location = appRelativeLocation(line, appOrigin);
		if (!location) continue;
		const [module, sourceLine, sourceColumn] = location.split(':');
		const frame: NonNullable<NormalizedBrowserFailure['frames']>[number] = {
			module,
			function: 'browser',
			line: Number(sourceLine ?? 0)
		};
		if (sourceColumn) frame.column = Number(sourceColumn);
		frames.push(frame);
	}
	return frames;
}

function stackLines(stack: string): string[] {
	return stack
		.slice(0, 64 * 1024)
		.split('\n')
		.slice(0, maxStackLines)
		.filter((line) => /^\s*at\s/.test(line) || /^[A-Za-z0-9_.$<>]*@/.test(line));
}

/** True when every script in the stack belongs to a browser extension or another site. */
function isForeignStack(stack: string | undefined, appOrigin: string | undefined): boolean {
	if (!stack || !appOrigin) return false;
	const scripts = stackLines(stack).filter((line) => /[\w+.-]+:\/\//.test(line));
	return scripts.length > 0 && scripts.every((line) => !line.includes(`${appOrigin}/`));
}

/**
 * The first place in our own code and what called it. Svelte runs every
 * component, so its frames say nothing about which one failed. They stay only
 * when there is nothing else.
 */
function usefulFrames(
	frames: NonNullable<NormalizedBrowserFailure['frames']>,
	frameworkModule: string | undefined
): NonNullable<NormalizedBrowserFailure['frames']> {
	const own = frames.filter((frame) => frame.module !== frameworkModule);
	return (own.length ? own : frames).slice(0, reportedFrames);
}

/** The built script that holds Svelte. Its name changes with every build, so ask a call through it. */
function svelteModule(): string | undefined {
	const frames = parseFirstPartyFrames(
		untrack(() => new Error().stack),
		window.location.origin
	);
	return frames.find((frame) => frame.module !== frames[0]?.module)?.module;
}

function appRelativeLocation(line: string, appOrigin: string | undefined): string | null {
	// Read a whole V8 or Firefox/Safari callsite, never a URL embedded in prose.
	const match =
		/^(?:at (?:async )?(?:[^(]*\()?|[\w.$<>]*@)(https?:\/\/[^/\s)]+)?(\/_app\/immutable\/(?:chunks|nodes|entry)\/[\w.-]+\.js)(?:[?#][^\s)]*?)?(:\d{1,9}(?::\d{1,9})?)\)?$/.exec(
			line.trim()
		);
	if (!match) return null;
	const [, origin, path, position] = match;
	if (origin && origin !== appOrigin) return null;
	const location = path + position;
	return location.length <= 160 ? location : null;
}

function safeOperation(routePath: string): string | null {
	// Callers supply route templates, never pathname. Remove SvelteKit groups
	// and parameter names before restricting the remaining static route text.
	const cleaned = routePath
		.replace(/\/\([^/]+\)/g, '')
		.replace(/\[[^/]+\]/g, ':param')
		.split('?')[0]
		.split('#')[0]
		.replace(/[^A-Za-z0-9_/.:-]/g, '-')
		.slice(0, 160);
	if (!cleaned.startsWith('/') || cleaned === '/') return cleaned === '/' ? '/' : null;
	return cleaned;
}

/** Before the first page is known, and for addresses without one. */
const UNKNOWN_ROUTE = '/unknown';

let configPromise: Promise<boolean> | null = null;

function readPrivacySignals(): Pick<BrowserDiagnosticsGate, 'doNotTrack' | 'globalPrivacyControl'> {
	if (typeof navigator === 'undefined') return { doNotTrack: null, globalPrivacyControl: false };
	return {
		doNotTrack: typeof navigator.doNotTrack === 'string' ? navigator.doNotTrack : null,
		// SAFETY: globalPrivacyControl is a documented optional Navigator field;
		// the assertion only reads it and treats every non-true value as absent.
		globalPrivacyControl:
			(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true
	};
}

async function maintainerDiagnosticsEnabled(): Promise<boolean> {
	if (typeof window === 'undefined') return false;
	const signals = readPrivacySignals();
	if (signals.doNotTrack === '1' || signals.doNotTrack === 'yes') return false;
	if (signals.globalPrivacyControl === true) return false;
	configPromise ??= client.GET('/diagnostics/public-config', {}).then(
		({ data }) =>
			maintainerDiagnosticsAllowed({
				...signals,
				configEnabled: data?.enabled === true
			}),
		() => false
	);
	return configPromise;
}

async function sendNormalized(
	kind: BrowserFailureKind,
	error: BrowserFailureSource | null
): Promise<void> {
	if (!error) return;
	// The page can change while the setting loads.
	const route = page.route.id ?? UNKNOWN_ROUTE;
	if (!(await maintainerDiagnosticsEnabled())) return;
	const failure = normalizeBrowserFailure(
		kind,
		error.name,
		error.message,
		error.stack,
		route,
		window.location.origin,
		svelteModule()
	);
	if (!failure) return;
	await maybeReportBrowserFailure(failure, {
		postReport: (body) => client.POST('/diagnostics/report', { body }).then(() => undefined)
	});
}

// installMaintainerDiagnosticsCapture reports uncaught browser failures
// through the viewer's own instance, parallel to (never replacing) the
// operator's analytics channel. No direct external path exists: when the
// backend is down, browser reports are lost rather than rerouted.
export function installMaintainerDiagnosticsCapture(): () => void {
	if (typeof window === 'undefined') return () => undefined;
	let active = true;
	const onError = (event: ErrorEvent) => {
		if (!active || event.defaultPrevented) return;
		void sendNormalized('error', failureFromErrorEvent(event));
	};
	const onUnhandledRejection = (event: PromiseRejectionEvent) => {
		if (!active || event.defaultPrevented) return;
		void sendNormalized('unhandledrejection', failureFromRejection(event.reason));
	};
	window.addEventListener('error', onError);
	window.addEventListener('unhandledrejection', onUnhandledRejection);
	return () => {
		active = false;
		window.removeEventListener('error', onError);
		window.removeEventListener('unhandledrejection', onUnhandledRejection);
	};
}
