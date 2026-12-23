/* What to do when a browser or the operating system blocks a camera, microphone or screen. */

import { m } from '#lib/paraglide/messages.js';

type BlockedBy = 'site' | 'system';

/** Chromium names the operating system in the error when the block is outside the browser. */
export function blockedBy(cause: unknown): BlockedBy {
	return cause instanceof Error && /by system/i.test(cause.message) ? 'system' : 'site';
}

export function permissionHelp(source: BlockedBy, userAgent = navigator.userAgent): string {
	const phone = /Android|iPhone|iPad|Mobile/i.test(userAgent);
	if (source === 'system' && !phone) {
		if (/Mac OS X/i.test(userAgent)) return m.record_blocked_macos();
		if (/Windows/i.test(userAgent)) return m.record_blocked_windows();
	}
	if (phone) return m.record_blocked_other();
	if (/Firefox\//i.test(userAgent)) return m.record_blocked_firefox();
	if (/Chrome\//i.test(userAgent)) return m.record_blocked_chromium();
	if (/Safari\//i.test(userAgent)) return m.record_blocked_safari();
	return m.record_blocked_other();
}
