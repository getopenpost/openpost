// Safe browser storage helpers that tolerate unavailable, private-mode,
// or quota-exceeded storage without repeating try/catch blocks across stores.

function browserLocalStorage(): Storage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

function browserSessionStorage(): Storage | null {
	try {
		return globalThis.sessionStorage ?? null;
	} catch {
		return null;
	}
}

export function readLocalStorage(key: string): string | null {
	try {
		return browserLocalStorage()?.getItem(key) ?? null;
	} catch {
		return null;
	}
}

export function writeLocalStorage(key: string, value: string): void {
	try {
		browserLocalStorage()?.setItem(key, value);
	} catch {
		// Keep the in-memory choice when browser storage is blocked or full.
	}
}

export function removeLocalStorage(key: string): void {
	try {
		browserLocalStorage()?.removeItem(key);
	} catch {
		// Nothing persisted to clear when browser storage is blocked.
	}
}

export function readSessionStorage(key: string): string | null {
	try {
		return browserSessionStorage()?.getItem(key) ?? null;
	} catch {
		return null;
	}
}

export function writeSessionStorage(key: string, value: string): void {
	try {
		browserSessionStorage()?.setItem(key, value);
	} catch {
		// Keep the in-memory choice when session storage is blocked or full.
	}
}

export function removeSessionStorage(key: string): void {
	try {
		browserSessionStorage()?.removeItem(key);
	} catch {
		// Nothing persisted to clear when session storage is blocked.
	}
}
