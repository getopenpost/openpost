import { describe, expect, it } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
import {
	publicationStatusLabel,
	publicationStatusTextClass,
	publicationStatusTone
} from './publication-status';

describe('publication-status', () => {
	it('presents ready publications as pending with info styling rather than draft', () => {
		expect(publicationStatusLabel('ready')).toBe(m.common_pending());
		expect(publicationStatusLabel('ready')).not.toBe(m.activity_status_draft());
		expect(publicationStatusTone('ready')).toBe('info');
		expect(publicationStatusTextClass('ready')).toBe(publicationStatusTextClass('publishing'));
	});
});
