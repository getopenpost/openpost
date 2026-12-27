import type { components } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';

export type Recipient = Pick<
	components['schemas']['OwnerCustomer'],
	'id' | 'email' | 'test' | 'email_availability'
>;

export function emailRestriction(person: Recipient) {
	switch (person.email_availability) {
		case 'available':
			return '';
		case 'unsubscribed':
			return m.owner_email_unsubscribed();
		case 'unverified':
			return m.owner_email_unverified();
		default:
			return m.owner_email_unavailable();
	}
}
