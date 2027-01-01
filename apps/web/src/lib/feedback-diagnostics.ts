export interface FeedbackFailedRequest {
	method: string;
	path: string;
	status: number;
	duration_ms: number;
	timestamp: string;
}

export interface FeedbackClientError {
	name: string;
	message: string;
	timestamp: string;
}

export interface FeedbackDiagnosticsSnapshot {
	route_path: string;
	component?: string;
	viewport: {
		width: number;
		height: number;
		pixel_ratio: number;
	};
	browser: string;
	navigation: string[];
	failed_requests: FeedbackFailedRequest[];
	errors: FeedbackClientError[];
}

// The trail survives reloads in this tab, so an error that made someone reload
// still reaches the report. It never leaves the browser unless they opt in.
const STORAGE_KEY = 'openpost.feedback-diagnostics';

interface StoredTrail {
	navigation: string[];
	failedRequests: FeedbackFailedRequest[];
	errors: FeedbackClientError[];
}

function isPlainObject(value: unknown): value is object {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStringField(raw: unknown, key: string): string | null {
	if (!isPlainObject(raw)) return null;
	const value: unknown = Object.getOwnPropertyDescriptor(raw, key)?.value;
	return typeof value === 'string' ? value : null;
}

function parseFiniteField(raw: unknown, key: string): number | null {
	if (!isPlainObject(raw)) return null;
	const value: unknown = Object.getOwnPropertyDescriptor(raw, key)?.value;
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseFailedRequest(raw: unknown): FeedbackFailedRequest | null {
	const method = parseStringField(raw, 'method');
	const path = parseStringField(raw, 'path');
	const status = parseFiniteField(raw, 'status');
	const duration_ms = parseFiniteField(raw, 'duration_ms');
	const timestamp = parseStringField(raw, 'timestamp');
	if (
		method === null ||
		path === null ||
		status === null ||
		duration_ms === null ||
		timestamp === null
	) {
		return null;
	}
	return { method, path: safeFeedbackPath(path), status, duration_ms, timestamp };
}

function parseClientError(raw: unknown): FeedbackClientError | null {
	const name = parseStringField(raw, 'name');
	const message = parseStringField(raw, 'message');
	const timestamp = parseStringField(raw, 'timestamp');
	if (name === null || message === null || timestamp === null) return null;
	return { name: safeErrorName(name), message: sanitizeFeedbackErrorMessage(message), timestamp };
}

function parseStringList(raw: unknown): string[] | null {
	if (!Array.isArray(raw)) return null;
	const items: string[] = [];
	for (const item of raw) {
		if (typeof item !== 'string') return null;
		items.push(safeFeedbackPath(item));
	}
	return items;
}

function parseFailedRequestList(raw: unknown): FeedbackFailedRequest[] | null {
	if (!Array.isArray(raw)) return null;
	const items: FeedbackFailedRequest[] = [];
	for (const item of raw) {
		const parsed = parseFailedRequest(item);
		if (!parsed) return null;
		items.push(parsed);
	}
	return items;
}

function parseClientErrorList(raw: unknown): FeedbackClientError[] | null {
	if (!Array.isArray(raw)) return null;
	const items: FeedbackClientError[] = [];
	for (const item of raw) {
		const parsed = parseClientError(item);
		if (!parsed) return null;
		items.push(parsed);
	}
	return items;
}

function parseStoredTrail(raw: unknown): StoredTrail | null {
	if (
		!isPlainObject(raw) ||
		!('navigation' in raw) ||
		!('failedRequests' in raw) ||
		!('errors' in raw)
	) {
		return null;
	}
	const navigation = parseStringList(raw.navigation);
	const failedRequests = parseFailedRequestList(raw.failedRequests);
	const errors = parseClientErrorList(raw.errors);
	if (!navigation || !failedRequests || !errors) return null;
	return { navigation, failedRequests, errors };
}

class FeedbackDiagnostics {
	private navigation: string[] = [];
	private failedRequests: FeedbackFailedRequest[] = [];
	private errors: FeedbackClientError[] = [];
	private requestStarts = new WeakMap<Request, number>();
	private initialized = false;

	reset() {
		this.navigation = [];
		this.failedRequests = [];
		this.errors = [];
		this.requestStarts = new WeakMap();
	}

	initialize() {
		if (this.initialized || typeof window === 'undefined') return;
		this.initialized = true;
		this.restore();
		this.persist();
		window.addEventListener('error', (event) => {
			this.recordError(event.error instanceof Error ? event.error : new Error(event.message));
		});
		window.addEventListener('unhandledrejection', (event) => {
			const reason = event.reason;
			this.recordError(reason instanceof Error ? reason : new Error('Unhandled promise rejection'));
		});
	}

	recordNavigation(value: string) {
		const path = safeFeedbackPath(value);
		if (!path || this.navigation.at(-1) === path) return;
		this.navigation = [...this.navigation, path].slice(-10);
		this.persist();
	}

	recordRequestStart(request: Request) {
		this.requestStarts.set(request, performance.now());
	}

	recordResponse(request: Request, response: Response) {
		if (response.status < 400) return;
		const parsed = new URL(request.url, window.location.origin);
		const path = safeFeedbackPath(parsed.pathname);
		if (!path.startsWith('/api/v1/')) return;
		const startedAt = this.requestStarts.get(request) ?? performance.now();
		this.failedRequests = [
			...this.failedRequests,
			{
				method: request.method.slice(0, 8).toUpperCase(),
				path,
				status: response.status,
				duration_ms: Math.max(0, Math.min(60_000, Math.round(performance.now() - startedAt))),
				timestamp: new Date().toISOString()
			}
		].slice(-15);
		this.persist();
	}

	/** Errors and failed API requests recorded in this tab. */
	problemCount() {
		return this.errors.length + this.failedRequests.length;
	}

	snapshot(routePath: string, component = ''): FeedbackDiagnosticsSnapshot {
		return {
			route_path: safeFeedbackPath(routePath),
			component: safeText(component, 80) || undefined,
			viewport: {
				width: Math.min(window.innerWidth, 4096),
				height: Math.min(window.innerHeight, 4096),
				pixel_ratio: Math.min(window.devicePixelRatio || 1, 2)
			},
			browser: browserFamilyVersion(),
			navigation: [...this.navigation],
			failed_requests: this.failedRequests.map((request) => ({ ...request })),
			errors: this.errors.map((error) => ({ ...error }))
		};
	}

	private recordError(error: Error) {
		const message = sanitizeFeedbackErrorMessage(error.message);
		const name = safeErrorName(error.name);
		if (!name && !message) return;
		this.errors = [...this.errors, { name, message, timestamp: new Date().toISOString() }].slice(
			-10
		);
		this.persist();
	}

	private persist() {
		if (!this.initialized) return;
		try {
			const trail: StoredTrail = {
				navigation: this.navigation,
				failedRequests: this.failedRequests,
				errors: this.errors
			};
			sessionStorage.setItem(STORAGE_KEY, JSON.stringify(trail));
		} catch {
			// Storage can be full or blocked; the in-memory trail still works.
		}
	}

	private restore() {
		try {
			const raw = sessionStorage.getItem(STORAGE_KEY);
			if (!raw) return;
			const stored = parseStoredTrail(JSON.parse(raw));
			if (!stored) return;
			// Anything recorded before initialize() is newer than the stored trail.
			this.navigation = [...stored.navigation, ...this.navigation].slice(-10);
			this.failedRequests = [...stored.failedRequests, ...this.failedRequests].slice(-15);
			this.errors = [...stored.errors, ...this.errors].slice(-10);
		} catch {
			// A blocked or corrupt entry starts a fresh trail.
		}
	}
}

export function safeFeedbackPath(
	value: string,
	origin = typeof window === 'undefined' ? 'https://openpost.invalid' : window.location.origin
) {
	try {
		const path = new URL(value, origin).pathname;
		if (path.startsWith('/u/')) return '/u/:param';
		if (path.startsWith('/themes/')) return '/themes/:param';
		return path.startsWith('/') ? path.slice(0, 240) : '';
	} catch {
		return '';
	}
}

export function sanitizeFeedbackErrorMessage(value: string) {
	const normalized = value.toLowerCase();
	if (/\b(abort|cancel(?:led|ed)?)\b/.test(normalized)) return 'Client operation cancelled';
	if (/\b(timeout|timed out)\b/.test(normalized)) return 'Client operation timed out';
	if (/\b(network|fetch|offline|connection)\b/.test(normalized)) return 'Network request failed';
	if (/\b(permission|not allowed|denied)\b/.test(normalized))
		return 'Client permission check failed';
	return 'Client operation failed';
}

const errorNames = new Set([
	'Error',
	'TypeError',
	'RangeError',
	'ReferenceError',
	'SyntaxError',
	'AbortError',
	'SecurityError',
	'NotAllowedError',
	'QuotaExceededError',
	'NetworkError',
	'TimeoutError',
	'InvalidStateError',
	'NotSupportedError'
]);

function safeErrorName(name: string) {
	return errorNames.has(name) ? name : 'Error';
}

function safeText(value: string, length: number) {
	let cleaned = '';
	for (const character of value) {
		const code = character.charCodeAt(0);
		if (code >= 0x20 && code !== 0x7f) cleaned += character;
	}
	return cleaned.trim().slice(0, length);
}

function browserFamilyVersion() {
	const ua = navigator.userAgent;
	const candidates: Array<[string, RegExp]> = [
		['Edge', /Edg\/(\d+(?:\.\d+)?)/],
		['Chrome', /Chrome\/(\d+(?:\.\d+)?)/],
		['Firefox', /Firefox\/(\d+(?:\.\d+)?)/],
		['Safari', /Version\/(\d+(?:\.\d+)?).*Safari/]
	];
	for (const [family, pattern] of candidates) {
		const match = ua.match(pattern);
		if (match?.[1]) return `${family} ${match[1]}`;
	}
	return 'Other browser';
}

export const feedbackDiagnostics = new FeedbackDiagnostics();
