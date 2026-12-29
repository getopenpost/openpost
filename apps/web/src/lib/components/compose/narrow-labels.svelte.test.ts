import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import AuthProviderButtons from '../auth-provider-buttons.svelte';
import MentionProfileField from './mention-profile-field.svelte';
import SharedPollEditor from './shared-poll-editor.svelte';
import '../../../routes/layout.css';

const domain = 'internationalcommunications.northwind-industries.example.com';

afterEach(() => {
	document.documentElement.style.removeProperty('font-size');
	document.documentElement.removeAttribute('dir');
	document.documentElement.classList.remove('dark');
});

it.each([
	{ dir: 'ltr', width: 320, size: '200%' },
	{ dir: 'rtl', width: 320, size: '200%' },
	{ dir: 'ltr', width: 390, size: '100%' },
	{ dir: 'rtl', width: 1280, size: '100%' }
])(
	'keeps sign-in and destination names readable at $width px ($dir, $size)',
	async ({ dir, width, size }) => {
		await page.viewport(width, 1000);
		document.documentElement.style.fontSize = size;
		document.documentElement.dir = dir;
		document.documentElement.classList.toggle('dark', dir === 'rtl');
		await render(AuthProviderButtons, {
			providers: [{ id: 'corporate', name: domain, kind: 'sso', start_url: '' }],
			returnPath: '/'
		});
		await render(MentionProfileField, {
			workspaceId: 'ws',
			label: `Mastodon (${domain})`,
			value: { provider: 'mastodon', text: '' },
			onchange: vi.fn()
		});
		const handle = `@alexandra@${domain}`;
		await render(SharedPollEditor, {
			open: false,
			body: '',
			activeDestinationId: null,
			value: {
				question: 'Which day?',
				options: [
					{ id: 'a', text: 'Mon' },
					{ id: 'b', text: 'Tue' }
				],
				duration_seconds: 86400,
				destinations: {}
			},
			destinations: [{ id: 'one', label: handle, fields: [], body: '' }],
			onChange: vi.fn(),
			onOpenChange: vi.fn(),
			onOpenDestination: vi.fn(),
			onCustomizeText: vi.fn(),
			onLegacySettings: vi.fn()
		});
		for (const element of [
			page
				.getByRole('button', { name: /internationalcommunications/ })
				.first()
				.element(),
			page.getByText(`Mastodon (${domain})`).element(),
			page.getByRole('button', { name: handle }).element(),
			page.getByTestId('shared-poll-editor').element(),
			document.documentElement
		]) {
			expect
				.soft(element.scrollWidth, element.tagName)
				.toBeLessThanOrEqual(element.clientWidth + 1);
			expect.soft(element.getBoundingClientRect().width).toBeLessThanOrEqual(width);
		}
	}
);
