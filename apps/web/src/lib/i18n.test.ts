import { describe, expect, it } from 'vitest';
import { offlineTranslations } from './offline-translations';
import { getLocaleRegion, getLocaleTag, localeLabels } from './i18n';
import { getTextDirection } from './paraglide/runtime';

describe('Arabic locale formatting', () => {
	it('formats Arabic with Arabic month names, Western digits, valid region fallback and RTL direction', () => {
		const locale = getLocaleTag('ar');
		expect(localeLabels.ar).toBe('العربية');
		expect(getLocaleRegion('ar')).toBe('US');
		expect(getLocaleRegion('pt-BR')).toBe('BR');
		expect(getTextDirection('ar')).toBe('rtl');
		expect(getTextDirection('en')).toBe('ltr');
		expect(new Intl.NumberFormat(locale).format(12345.6)).toBe('12,345.6');
		expect(
			new Intl.DateTimeFormat(locale, {
				day: 'numeric',
				month: 'long',
				year: 'numeric',
				timeZone: 'UTC'
			}).formatToParts(new Date('2026-10-14T12:00:00Z'))
		).toEqual(
			expect.arrayContaining([
				{ type: 'day', value: '14' },
				{ type: 'month', value: 'أكتوبر' },
				{ type: 'year', value: '2026' }
			])
		);
		expect(offlineTranslations.ar[2]).toBe('إعادة المحاولة');
	});
});

describe('Polish locale formatting', () => {
	it('formats Polish with Polish month names, Polish separators and the Polish region', () => {
		const locale = getLocaleTag('pl');
		expect(localeLabels.pl).toBe('Polski');
		expect(getLocaleRegion('pl')).toBe('PL');
		expect(getTextDirection('pl')).toBe('ltr');
		expect(new Intl.NumberFormat(locale).format(12345.6)).toBe('12\u00a0345,6');
		expect(
			new Intl.DateTimeFormat(locale, {
				day: 'numeric',
				month: 'long',
				timeZone: 'UTC'
			}).format(new Date('2026-10-14T12:00:00Z'))
		).toBe('14 października');
		expect(offlineTranslations.pl[2]).toBe('Spróbuj ponownie');
	});
});

describe('Dutch locale formatting', () => {
	it('formats Dutch with Dutch month names, Dutch separators and the Dutch region', () => {
		const locale = getLocaleTag('nl');
		expect(localeLabels.nl).toBe('Nederlands');
		expect(getLocaleRegion('nl')).toBe('NL');
		expect(getTextDirection('nl')).toBe('ltr');
		expect(new Intl.NumberFormat(locale).format(12345.6)).toBe('12.345,6');
		expect(
			new Intl.DateTimeFormat(locale, {
				day: 'numeric',
				month: 'long',
				timeZone: 'UTC'
			}).format(new Date('2026-10-14T12:00:00Z'))
		).toBe('14 oktober');
		expect(offlineTranslations.nl[2]).toBe('Opnieuw proberen');
	});
});

it('offers Slovak and formats publication dates for Slovakia', () => {
	expect(localeLabels.sk).toBe('Slovenčina');
	expect(getLocaleRegion('sk')).toBe('SK');
	expect(
		new Intl.DateTimeFormat(getLocaleTag('sk'), {
			day: 'numeric',
			month: 'long',
			timeZone: 'UTC'
		}).format(new Date('2026-10-14T12:00:00Z'))
	).toBe('14. októbra');
	expect(offlineTranslations.sk[2]).toBe('Skúsiť znova');
});
