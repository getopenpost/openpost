import type { About } from '#lib/demos/registry.ts';

export default {
	name: 'Telemetry consent',
	group: 'Components',
	summary: 'Lets people choose how the app measures usage.',
	source: '@openpost/ui/components/telemetry-consent',
	recipes: ['button'],
	colors: ['canvas', 'ink', 'border'],
	demos: [
		{
			file: 'preferences',
			title: 'Analytics preferences',
			note: 'This example doesn’t collect data or save your choice.'
		}
	]
} satisfies About;
