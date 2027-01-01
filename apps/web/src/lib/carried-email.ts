let carried = '';

/** Keeps a typed email for the other sign-in page. It stays in memory, never in the address. */
export function carryEmail(email: string) {
	carried = email;
}

/** The email carried from the other page, once. */
export function takeCarriedEmail(): string {
	const email = carried;
	carried = '';
	return email;
}
