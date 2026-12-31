import { describe, expect, it } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
import { publicationStatusLabel } from './publication-status';

describe('publication-status', () => {
	it('presents ready publications as pending rather than draft', () => {
		expect(publicationStatusLabel('ready')).toBe(m.common_pending());
		expect(publicationStatusLabel('ready')).not.toBe(m.activity_status_draft());
	});
});
