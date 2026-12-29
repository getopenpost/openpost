import { describe, expect, it } from 'vitest';
import {
	DEFAULT_INTERFACE_SOUND_SETTINGS,
	parseInterfaceSoundSettings
} from './sound-preferences.svelte';

describe('parseInterfaceSoundSettings', () => {
	it('handles legacy on/off and empty values', () => {
		expect(parseInterfaceSoundSettings(null)).toEqual(DEFAULT_INTERFACE_SOUND_SETTINGS);
		expect(parseInterfaceSoundSettings('')).toEqual(DEFAULT_INTERFACE_SOUND_SETTINGS);
		expect(parseInterfaceSoundSettings('on')).toEqual({
			...DEFAULT_INTERFACE_SOUND_SETTINGS,
			enabled: true
		});
		expect(parseInterfaceSoundSettings('off')).toEqual({
			...DEFAULT_INTERFACE_SOUND_SETTINGS,
			enabled: false
		});
	});

	it('parses valid v1 and versionless payloads, clamping volume and stripping extra keys', () => {
		expect(
			parseInterfaceSoundSettings(
				JSON.stringify({
					version: 1,
					enabled: true,
					volume: 0.45,
					theme: 'crisp',
					extra: 'ignored'
				})
			)
		).toEqual({
			enabled: true,
			volume: 0.45,
			theme: 'crisp'
		});

		expect(
			parseInterfaceSoundSettings(JSON.stringify({ enabled: false, volume: 2.5, theme: 'velvet' }))
		).toEqual({
			enabled: false,
			volume: 1,
			theme: 'velvet'
		});

		expect(
			parseInterfaceSoundSettings(
				JSON.stringify({
					version: 1,
					enabled: true,
					volume: -0.4,
					theme: 'signature'
				})
			)
		).toEqual({
			enabled: true,
			volume: 0,
			theme: 'signature'
		});
	});

	it('falls back to defaults for malformed or invalid payloads', () => {
		const invalidPayloads = [
			'{not-json',
			'null',
			'[]',
			JSON.stringify({
				version: 2,
				enabled: true,
				volume: 0.5,
				theme: 'signature'
			}),
			JSON.stringify({
				version: '1',
				enabled: true,
				volume: 0.5,
				theme: 'signature'
			}),
			JSON.stringify({
				version: null,
				enabled: true,
				volume: 0.5,
				theme: 'signature'
			}),
			JSON.stringify({ enabled: 'true', volume: 0.5, theme: 'signature' }),
			JSON.stringify({ enabled: true, volume: '0.5', theme: 'signature' }),
			JSON.stringify({ enabled: true, volume: null, theme: 'signature' }),
			JSON.stringify({ enabled: true, volume: 0.5, theme: 'unknown' }),
			JSON.stringify({ enabled: true, volume: 0.5 })
		];

		for (const payload of invalidPayloads) {
			expect(parseInterfaceSoundSettings(payload)).toEqual(DEFAULT_INTERFACE_SOUND_SETTINGS);
		}
	});
});
