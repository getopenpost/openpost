import { page } from 'vitest/browser';
import { parseComposerSettingsRecord } from './compose/publication-codec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { SocialAccount } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import DestinationSettingsDialog from './destination-settings-dialog.svelte';

type SettingDefinition = components['schemas']['SettingDefinition'];

const xAccount: SocialAccount = {
	id: 'x-main',
	slug: 'x-main',
	platform: 'x',
	account_id: '123',
	account_username: 'rodrgds',
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	grant_destination_count: 1,
	shared_grant: false,
	messaging_supported: true,
	messages_enabled: false,
	thread_replies_supported: true
};

const youtubeAccount: SocialAccount = {
	...xAccount,
	id: 'youtube-main',
	slug: 'youtube-main',
	platform: 'youtube',
	account_id: 'channel-1',
	account_username: 'OpenPost channel'
};

const discordAccount: SocialAccount = {
	...xAccount,
	id: 'discord-bot',
	slug: 'discord-bot',
	platform: 'discord_bot',
	account_id: 'guild-1',
	account_username: 'OpenPost bot'
};

function setting(
	key: string,
	label: string,
	overrides: Partial<SettingDefinition> = {}
): SettingDefinition {
	return {
		key,
		message_key: `publishing.setting.${key.replaceAll('_', '.')}`,
		label,
		group: 'content',
		control: 'text',
		type: 'text',
		scope: 'destination',
		intents: ['post'],
		output_profiles: ['x.post'],
		media_shapes: ['text'],
		required: false,
		required_policy: 'never',
		constraints: {},
		...overrides
	};
}

async function userEventEscape(): Promise<void> {
	document.activeElement?.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
	);
	await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
}

describe('DestinationSettingsDialog', () => {
	it('adds an exact Instagram match alongside existing and manually typed collaborators', async () => {
		const onChange = vi.fn();
		const onOptionSearch = vi.fn();
		const field = setting('collaborators', 'Collaborators', {
			type: 'tags',
			control: 'user_picker',
			options_source: 'instagram_professional_accounts'
		});
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: { ...xAccount, platform: 'instagram' },
				settings: [field],
				values: { collaborators: 'first' },
				onOptionSearch,
				onChange
			}
		});
		const input = screen.getByLabelText('Collaborators');
		await input.fill('@Blue.Bottle');
		await vi.waitFor(() => expect(onOptionSearch).toHaveBeenCalledWith(field, '@Blue.Bottle'));
		await screen.rerender({
			optionGroups: {
				instagram_professional_accounts: [
					{ value: 'blue.bottle', label: '@blue.bottle · Blue Bottle' }
				]
			}
		});
		const match = screen.getByRole('button', {
			name: '@blue.bottle · Blue Bottle'
		});
		await match.click();
		expect(onChange).toHaveBeenCalledExactlyOnceWith('collaborators', 'first, blue.bottle');
		await screen.rerender({ values: { collaborators: 'first, blue.bottle' } });
		await input.fill('blue');
		expect(match.query()).toBeNull();
		await input.fill('@personal');
		await screen.getByRole('button', { name: 'Done', exact: true }).click();
		expect(onChange).toHaveBeenLastCalledWith('collaborators', 'first, blue.bottle, personal');
	});

	it.each([
		['facebook', 'thumbnail_media_id'],
		['instagram', 'cover_media_id']
	])('reuses an attached image for a %s Reel without uploading it', async (platform, key) => {
		const onChange = vi.fn();
		const onFileChange = vi.fn();
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: { ...xAccount, platform },
				settings: [
					setting(key, 'Cover image', {
						type: 'media',
						control: 'media_picker'
					})
				],
				values: {},
				onChange,
				onFileChange,
				coverImages: [{ id: 'poster-1', mimeType: 'image/jpeg' }]
			}
		});
		await screen
			.getByRole('button', {
				name: 'Use image 1 from this post as the cover'
			})
			.click();
		expect(onChange).toHaveBeenCalledWith(key, 'poster-1');
		expect(onFileChange).not.toHaveBeenCalled();
	});

	it('requires an explicit TikTok confirmation and sends the selected Zernio audience unchanged', async () => {
		const onChange = vi.fn();
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: { ...xAccount, platform: 'tiktok', publishing_backend: 'zernio' },
				settings: [
					setting('privacy_level', 'Who can view this post', {
						control: 'select',
						type: 'select',
						required: true,
						options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY']
					}),
					setting('content_preview_confirmed', 'I previewed this post', {
						control: 'boolean',
						type: 'boolean',
						required: true
					}),
					setting('express_consent_given', 'I agree to publish this post to TikTok', {
						control: 'boolean',
						type: 'boolean',
						required: true
					})
				],
				values: {
					privacy_level: 'PUBLIC_TO_EVERYONE',
					content_preview_confirmed: true,
					express_consent_given: false
				},
				onChange
			}
		});
		await screen.getByRole('button', { name: 'Done' }).click();
		await expect
			.element(screen.getByRole('alert'))
			.toHaveTextContent(/I agree to publish this post/);
		await screen.getByRole('checkbox', { name: /I agree to publish this post/ }).click();
		expect(onChange).toHaveBeenCalledWith('express_consent_given', true);
		await screen.getByRole('button', { name: 'Who can view this post' }).click();
		await screen.getByRole('option', { name: 'Only me' }).click();
		expect(onChange).toHaveBeenCalledWith('privacy_level', 'SELF_ONLY');
	});

	it('explains burned-in captions on Reels without guessing from a filtered catalog', async () => {
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: { ...xAccount, platform: 'instagram' },
				settings: [],
				values: {},
				onChange: vi.fn(),
				mediaItems: [{ id: 'one', label: 'Video', mimeType: 'video/mp4' }],
				formatValue: 'instagram.reel'
			}
		});
		await expect.element(screen.getByText(/burn them into the video/)).toBeVisible();
		await screen.rerender({
			account: youtubeAccount,
			formatValue: 'youtube.video'
		});
		await expect.element(screen.getByText(/burn them into the video/)).not.toBeInTheDocument();
	});

	it('edits YouTube translations and captions independently', async () => {
		const onChange = vi.fn();
		const onCaptionUpload = vi.fn().mockResolvedValue('new-track');
		const values = parseComposerSettingsRecord({
			default_language: 'en',
			localizations: { fr: { title: 'Bonjour', description: 'Bienvenue' } },
			caption_tracks: [{ media_id: 'existing', language_code: 'fr', name: 'Français' }]
		});
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: youtubeAccount,
				settings: [
					setting('default_language', 'Original language', {
						control: 'language'
					}),
					setting('localizations', 'Translated titles and descriptions', {
						type: 'json',
						control: 'structured_editor'
					}),
					setting('caption_tracks', 'Caption tracks', {
						type: 'json',
						control: 'structured_editor',
						group: 'media_accessibility'
					})
				],
				values,
				onChange,
				onCaptionUpload
			}
		});
		await expect.element(screen.getByLabelText('Translated title')).toHaveValue('Bonjour');
		await screen.getByLabelText('Language code').nth(0).fill('pt_BR');
		await screen.getByRole('button', { name: 'Add translation' }).click();
		expect(onChange).toHaveBeenLastCalledWith('localizations', {
			fr: { title: 'Bonjour', description: 'Bienvenue' },
			'pt-BR': { title: '', description: '' }
		});
		await screen.getByLabelText('Language code').nth(1).fill('es');
		await screen.getByLabelText('Display name').nth(1).fill('Español');
		const file = new File(['WEBVTT\n\n00:00.000 --> 00:01.000\nHola'], 'es.vtt', {
			type: 'text/vtt'
		});
		await screen.getByLabelText('Upload captions').upload(file);
		await vi.waitFor(() =>
			expect(onChange).toHaveBeenLastCalledWith('caption_tracks', [
				{ media_id: 'existing', language_code: 'fr', name: 'Français' },
				{
					media_id: 'new-track',
					language_code: 'es',
					name: 'Español',
					track_kind: 'standard'
				}
			])
		);
		await screen.getByRole('button', { name: 'Remove fr captions' }).click();
		expect(onChange).toHaveBeenLastCalledWith('caption_tracks', []);
		for (const width of [320, 390, 1280]) {
			await page.viewport(width, 800);
			const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
			await vi.waitFor(() =>
				expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1)
			);
		}
	});

	it('authors explicit disclosure answers and can restore the channel default', async () => {
		const onChange = vi.fn();
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: youtubeAccount,
				settings: [
					setting('self_declared_made_for_kids', 'Made for kids', {
						control: 'optional_boolean',
						type: 'boolean'
					})
				],
				values: {},
				onChange
			}
		});
		const choice = screen.getByRole('button', {
			name: 'Made for kids',
			exact: true
		});
		await expect.element(choice).toHaveTextContent('Not specified');
		await choice.click();
		await screen.getByRole('option', { name: 'No', exact: true }).click();
		expect(onChange).toHaveBeenLastCalledWith('self_declared_made_for_kids', false);
		await choice.click();
		await screen.getByRole('option', { name: 'Yes', exact: true }).click();
		expect(onChange).toHaveBeenLastCalledWith('self_declared_made_for_kids', true);
		await choice.click();
		await screen.getByRole('option', { name: 'Not specified', exact: true }).click();
		expect(onChange).toHaveBeenLastCalledWith('self_declared_made_for_kids', null);
	});

	afterEach(async () => {
		const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
		const doneButton = Array.from(dialog?.querySelectorAll('button') ?? []).find(
			(button) => button.textContent?.trim() === 'Done'
		);
		doneButton?.click();
		if (document.querySelector('[role="dialog"]')) {
			document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		}
		await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
	});

	it('keeps a required Discord channel editable when Done is pressed without a selection', async () => {
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: discordAccount,
				settings: [
					setting('channel_id', 'Channel', {
						control: 'remote_picker',
						type: 'select',
						options_source: 'discord_channels',
						required: true
					})
				],
				values: {},
				optionGroups: {
					discord_channels: [{ value: 'channel-1', label: 'Launches' }]
				},
				onChange: vi.fn()
			}
		});

		await screen.getByRole('button', { name: 'Done' }).click();
		await expect.element(screen.getByRole('dialog')).toBeVisible();
		await expect.element(screen.getByRole('alert')).toBeVisible();
		expect(screen.getByRole('alert').element().textContent).toContain('Channel');
		await vi.waitFor(() =>
			expect(document.activeElement).toBe(
				screen.getByRole('combobox', { name: 'Channel' }).element()
			)
		);
	});

	it.each([
		['invalid field collection', '{"fields":123}'],
		['missing nested text', '{"footer":{}}'],
		['unknown nested fields', '{"footer":{"text":"Thanks","extra":"preserve"}}']
	])('keeps an embed with %s editable as raw JSON', async (_case, embed) => {
		const onChange = vi.fn();
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: discordAccount,
				settings: [
					setting('embed', 'Embed', {
						control: 'structured_editor',
						type: 'json'
					})
				],
				values: { embed },
				onChange
			}
		});

		const rawEditor = screen.getByRole('textbox', { name: 'Embed JSON' });
		await expect.element(rawEditor).toHaveValue(embed);
		await expect.element(screen.getByRole('alert')).toBeVisible();
		expect(screen.getByRole('textbox', { name: 'Title' }).query()).toBeNull();
		await rawEditor.fill(`${embed} `);
		expect(onChange).toHaveBeenCalledWith('embed', `${embed} `);
	});

	it('chooses a TikTok photo cover from attached media rather than an arbitrary index', async () => {
		const onChange = vi.fn();
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: { ...xAccount, platform: 'tiktok' },
				settings: [
					setting('cover_index', 'Cover image', {
						control: 'cover_index',
						type: 'number'
					})
				],
				values: {},
				mediaItems: [
					{ id: 'photo-1', label: 'First photo', mimeType: 'image/jpeg' },
					{ id: 'photo-2', label: 'Second photo', mimeType: 'image/jpeg' }
				],
				onChange
			}
		});

		await screen.getByLabelText('Cover image').click();
		await screen.getByRole('option', { name: 'Second photo' }).click();
		expect(onChange).toHaveBeenCalledWith('cover_index', 1);
		expect(
			document.querySelector('input[type="number"][id="destination-setting-cover_index"]')
		).toBeNull();
	});

	it('keeps unavailable X capabilities out of the main settings while retaining their reasons', async () => {
		const quoteReason = 'Quote publishing requires X Enterprise API access.';
		const communityReason =
			'X has not granted this account access to Community publishing options.';
		const locationReason = 'X has not granted this account access to location publishing options.';
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: xAccount,
				settings: [
					setting('quote_url', 'Quote post', {
						control: 'quote_url',
						unavailable_reason: quoteReason
					}),
					setting('community_id', 'Community', {
						group: 'distribution',
						control: 'remote_picker',
						type: 'select',
						options_source: 'x_communities',
						unavailable_reason: communityReason
					}),
					setting('location_id', 'Location', {
						group: 'media_accessibility',
						control: 'remote_picker',
						type: 'select',
						options_source: 'x_locations',
						unavailable_reason: locationReason
					})
				],
				values: {},
				onChange: vi.fn()
			}
		});

		await expect.element(screen.getByRole('heading', { name: 'X settings' })).toBeVisible();
		await expect.element(screen.getByText('Unavailable (3)')).toBeVisible();
		await expect.element(screen.getByText(quoteReason)).not.toBeVisible();
		await screen.getByText('Unavailable (3)').click();
		await expect.element(screen.getByText(quoteReason)).toBeVisible();
		await expect.element(screen.getByText(communityReason)).toBeVisible();
		await expect.element(screen.getByText(locationReason)).toBeVisible();
		await expect.element(screen.getByRole('button', { name: 'Done' })).toBeVisible();

		expect(document.querySelector('input#destination-setting-quote_url')).toBeNull();
		expect(document.getElementById('destination-setting-community_id')).toBeNull();
		expect(document.getElementById('destination-setting-location_id')).toBeNull();
		expect(document.querySelectorAll('input[placeholder="Search options"]')).toHaveLength(0);
	});

	it('keeps an authored unsupported value and its reason inspectable', async () => {
		const quoteReason = 'Quote publishing requires X Enterprise API access.';
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: xAccount,
				settings: [
					setting('quote_url', 'Quote post', {
						control: 'quote_url',
						unavailable_reason: quoteReason
					}),
					setting('community_id', 'Community', {
						control: 'remote_picker',
						type: 'select',
						options_source: 'x_communities',
						unavailable_reason: 'Community publishing is unavailable.'
					})
				],
				values: { quote_url: 'https://x.com/example/status/1' },
				onChange: vi.fn()
			}
		});

		await expect.element(screen.getByText(quoteReason)).toBeVisible();
		await expect.element(screen.getByText('https://x.com/example/status/1')).toBeVisible();
		await expect.element(screen.getByText('Unavailable (1)')).toBeVisible();
		expect(document.getElementById('destination-setting-quote_url')?.textContent).toBe(
			'Quote post'
		);
	});

	describe('setting rules', () => {
		const toggle = (key: string, label: string, overrides: Partial<SettingDefinition> = {}) =>
			setting(key, label, {
				type: 'boolean',
				control: 'checkbox',
				...overrides
			});
		const family = [
			toggle('sponsored', 'Sponsored', {
				requires_any_of: ['own_brand', 'partner_brand'],
				requires_any_of_message: 'Pick who the sponsorship promotes.'
			}),
			toggle('own_brand', 'Own brand', { parent: 'sponsored' }),
			toggle('partner_brand', 'Partner brand', {
				parent: 'sponsored',
				disabled_when: [{ key: 'audience', operator: 'equals', value: 'private' }],
				disabled_reason: 'Partner posts must be visible to others.'
			})
		];

		it('reveals nested options under an enabled parent and clears them when it turns off', async () => {
			const onChange = vi.fn();
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: xAccount,
					settings: family,
					values: { sponsored: false },
					onChange
				}
			});
			await expect.element(screen.getByRole('switch', { name: 'Sponsored' })).toBeVisible();
			expect(screen.getByRole('switch', { name: 'Own brand' }).query()).toBeNull();

			await screen.rerender({ values: { sponsored: true, own_brand: true } });
			await expect.element(screen.getByRole('switch', { name: 'Own brand' })).toBeVisible();
			await expect.element(screen.getByRole('switch', { name: 'Partner brand' })).toBeVisible();

			await screen.getByRole('switch', { name: 'Sponsored' }).click();
			expect(onChange).toHaveBeenCalledWith('sponsored', false);
			expect(onChange).toHaveBeenCalledWith('own_brand', false);
			expect(onChange).toHaveBeenCalledWith('partner_brand', false);
		});

		it('treats a parent as on while a nested option is on', async () => {
			// Posts saved before the parent existed, or stored with the parent's
			// unset default of false, keep their nested choice.
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: xAccount,
					settings: family,
					values: { sponsored: false, own_brand: true },
					onChange: vi.fn()
				}
			});
			await expect.element(screen.getByRole('switch', { name: 'Own brand' })).toBeChecked();
			await expect.element(screen.getByRole('switch', { name: 'Partner brand' })).not.toBeChecked();
			await expect
				.element(screen.getByRole('switch', { name: 'Sponsored', exact: true }))
				.toBeChecked();
		});

		it('blocks Done until a required nested option is chosen', async () => {
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: xAccount,
					settings: family,
					values: { sponsored: true },
					onChange: vi.fn()
				}
			});
			const message = screen
				.getByRole('dialog')
				.getByText('Pick who the sponsorship promotes.', { exact: true });
			await expect.element(message).toBeVisible();
			await screen.getByRole('button', { name: 'Done' }).click();
			await expect.element(screen.getByRole('dialog')).toBeVisible();

			await screen.rerender({
				values: { sponsored: true, partner_brand: true }
			});
			expect(message.query()).toBeNull();
			await screen.getByRole('button', { name: 'Done' }).click();
			await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
		});

		it('disables an option with its reason while a conflicting value is set', async () => {
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: xAccount,
					settings: family,
					values: { sponsored: true, audience: 'private' },
					onChange: vi.fn()
				}
			});
			await expect.element(screen.getByRole('switch', { name: 'Partner brand' })).toBeDisabled();
			await expect
				.element(screen.getByText('Partner posts must be visible to others.'))
				.toBeVisible();
			await expect.element(screen.getByRole('switch', { name: 'Own brand' })).toBeEnabled();

			await screen.rerender({
				values: { sponsored: true, audience: 'public' }
			});
			await expect.element(screen.getByRole('switch', { name: 'Partner brand' })).toBeEnabled();
			expect(screen.getByText('Partner posts must be visible to others.').query()).toBeNull();
		});

		it('disables a choice whose rule matches and says why', async () => {
			const onChange = vi.fn();
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: xAccount,
					settings: [
						setting('audience', 'Audience', {
							type: 'select',
							control: 'select',
							required: true,
							options: ['public', 'private'],
							option_rules: [
								{
									value: 'private',
									disabled_when: [{ key: 'partner_brand', operator: 'equals', value: true }],
									reason: 'Partner posts cannot be private.'
								}
							]
						})
					],
					values: { audience: 'public', partner_brand: true },
					onChange
				}
			});
			await screen.getByLabelText('Audience').click();
			const privateOption = screen.getByRole('option', { name: /Private/ });
			await expect.element(privateOption).toHaveAttribute('aria-disabled', 'true');
			await expect.element(privateOption).toHaveTextContent('Partner posts cannot be private.');
			await expect
				.element(screen.getByRole('option', { name: 'Public' }))
				.not.toHaveAttribute('aria-disabled');
			await userEventEscape();
		});

		it('shows a setting notice after its anchor only while its conditions match', async () => {
			const notice = {
				key: 'sponsored_label',
				placement: 'setting' as const,
				after: 'own_brand',
				text: 'This post will be labeled as sponsored. Read the policy.',
				dependencies: [{ key: 'own_brand', operator: 'equals' as const, value: true }],
				links: [{ label: 'the policy', url: 'https://example.com/policy' }]
			};
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: xAccount,
					settings: [...family, setting('headline', 'Headline')],
					notices: [
						notice,
						{
							...notice,
							key: 'publish_only',
							placement: 'publish' as const,
							text: 'At publish time.'
						}
					],
					values: { sponsored: true, own_brand: false },
					onChange: vi.fn()
				}
			});
			expect(screen.getByText(/labeled as sponsored/).query()).toBeNull();

			await screen.rerender({ values: { sponsored: true, own_brand: true } });
			const shown = screen.getByText(/labeled as sponsored/);
			await expect.element(shown).toBeVisible();
			await expect
				.element(screen.getByRole('link', { name: 'the policy' }))
				.toHaveAttribute('href', 'https://example.com/policy');
			const ownBrand = document.getElementById('destination-setting-own_brand')!;
			const partner = document.getElementById('destination-setting-partner_brand')!;
			const noticeElement = shown.element();
			expect(
				ownBrand.compareDocumentPosition(noticeElement) & Node.DOCUMENT_POSITION_FOLLOWING
			).toBeTruthy();
			expect(
				noticeElement.compareDocumentPosition(partner) & Node.DOCUMENT_POSITION_FOLLOWING
			).toBeTruthy();
			expect(screen.getByText('At publish time.').query()).toBeNull();
		});

		it('shows required and everyday settings first and keeps the rest one press away', async () => {
			const onChange = vi.fn();
			const settings = [
				toggle('spoiler', 'Spoiler'),
				setting('location', 'Location'),
				toggle('partnership', 'Paid partnership'),
				setting('first_comment', 'First comment', { type: 'textarea' }),
				setting('audience', 'Audience', {
					type: 'select',
					control: 'select',
					required: true,
					options: ['public', 'private']
				})
			];
			const props = { open: true, account: xAccount, settings, values: {}, onChange };
			const screen = await render(DestinationSettingsDialog, { props });
			const audience = screen.getByRole('button', { name: 'Audience' });
			const comment = screen.getByRole('textbox', { name: 'First comment' });
			await expect.element(audience).toBeVisible();
			await expect.element(comment).toBeVisible();
			expect(
				audience.element().compareDocumentPosition(comment.element()) &
					Node.DOCUMENT_POSITION_FOLLOWING
			).toBeTruthy();
			await expect.element(screen.getByText('Required', { exact: true })).toBeVisible();
			const spoiler = screen.getByLabelText('Spoiler', { exact: true });
			await expect.element(spoiler).not.toBeVisible();
			await screen.getByText('More options').click();
			await expect.element(spoiler).toBeVisible();

			// Turning it on does not move it while the panel is open.
			await screen.rerender({ values: { audience: 'public', spoiler: true } });
			expect(spoiler.element().closest('details')).not.toBeNull();
			await screen.getByRole('button', { name: 'Done', exact: true }).click();
			await screen.unmount();

			const reopened = await render(DestinationSettingsDialog, {
				props: { ...props, values: { audience: 'public', spoiler: true } }
			});
			const used = reopened.getByLabelText('Spoiler', { exact: true });
			await expect.element(used).toBeVisible();
			expect(used.element().closest('details')).toBeNull();
		});

		it('opens the tucked-away settings when a check points at one of them', async () => {
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					initialSetting: 'location',
					account: xAccount,
					settings: [
						toggle('spoiler', 'Spoiler'),
						setting('location', 'Location'),
						toggle('partnership', 'Paid partnership'),
						setting('language', 'Language'),
						setting('first_comment', 'First comment', { type: 'textarea' })
					],
					values: {},
					onChange: vi.fn()
				}
			});
			await expect.element(screen.getByRole('textbox', { name: 'Location' })).toHaveFocus();
		});

		it('names the provider account the destination posts to', async () => {
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: xAccount,
					settings: [],
					postingAs: 'Creator Name',
					values: {},
					onChange: vi.fn()
				}
			});
			await expect.element(screen.getByText('Posting to Creator Name')).toBeVisible();
		});
	});

	describe('Discord mentions', () => {
		const discordMentionSettings = [
			setting('channel_id', 'Channel', {
				control: 'remote_picker',
				type: 'select',
				options_source: 'discord_channels',
				required: true
			}),
			setting('mention_policy', 'Mentions', {
				control: 'select',
				type: 'select',
				default: 'none',
				options: ['none', 'selected', 'everyone'],
				dependencies: [{ key: 'channel_id', operator: 'present' }],
				help: 'Controls which mentions in your post text send Discord notifications. No mentions blocks all pings.'
			}),
			setting('mention_role_ids', 'Mention role', {
				control: 'remote_picker',
				type: 'select',
				options_source: 'discord_roles',
				dependencies: [
					{ key: 'mention_policy', operator: 'equals', value: 'selected' },
					{ key: 'channel_id', operator: 'present' }
				],
				help: 'Allows pings for selected roles. Include their <@&role_id> tag in your post text.'
			})
		];

		it('shows the default policy without a duplicate None option', async () => {
			const onChange = vi.fn();
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: discordAccount,
					settings: discordMentionSettings,
					values: { channel_id: 'channel-1' },
					optionGroups: {
						discord_channels: [{ value: 'channel-1', label: '#announcements' }]
					},
					onChange
				}
			});

			const trigger = screen.getByRole('button', { name: 'Mentions', exact: true });
			await expect.element(trigger).toHaveTextContent('No mentions');
			await trigger.click();

			expect(screen.getByRole('option', { name: 'None', exact: true }).query()).toBeNull();
			await expect
				.element(screen.getByRole('option', { name: 'No mentions', exact: true }))
				.toBeVisible();
			await expect
				.element(screen.getByRole('option', { name: 'Selected people or roles', exact: true }))
				.toBeVisible();
			await expect
				.element(screen.getByRole('option', { name: '@everyone and @here', exact: true }))
				.toBeVisible();
			await screen.getByRole('option', { name: '@everyone and @here', exact: true }).click();
			expect(onChange).toHaveBeenLastCalledWith('mention_policy', 'everyone');
		});

		it('shows legacy mention settings only while a post still uses them', async () => {
			const legacySettings = discordMentionSettings.map((item) =>
				item.key === 'channel_id' ? item : { ...item, legacy: true }
			);
			const props = {
				open: true,
				account: discordAccount,
				settings: legacySettings,
				optionGroups: {
					discord_channels: [{ value: 'channel-1', label: '#announcements' }],
					discord_roles: [{ value: 'role-42', label: '@Launch crew' }]
				},
				onChange: vi.fn()
			};
			const fresh = await render(DestinationSettingsDialog, {
				props: { ...props, values: { channel_id: 'channel-1' } }
			});
			await expect.element(fresh.getByRole('dialog')).toBeVisible();
			expect(fresh.getByRole('button', { name: 'Mentions', exact: true }).query()).toBeNull();
			expect(fresh.getByText(/Unavailable/).query()).toBeNull();
			await fresh.getByRole('button', { name: 'Done', exact: true }).click();
			await fresh.unmount();

			const saved = await render(DestinationSettingsDialog, {
				props: {
					...props,
					values: {
						channel_id: 'channel-1',
						mention_policy: 'selected',
						mention_role_ids: ['role-42']
					}
				}
			});
			await expect
				.element(saved.getByRole('button', { name: 'Mentions', exact: true }))
				.toHaveTextContent('Selected people or roles');
			await expect
				.element(saved.getByRole('button', { name: 'Remove @Launch crew', exact: true }))
				.toBeVisible();
		});

		it('keeps a saved policy visible as disabled when channel permissions narrow it out', async () => {
			const narrowedSettings = discordMentionSettings.map((item) =>
				item.key === 'mention_policy' ? { ...item, options: ['none', 'selected'] } : item
			);
			const screen = await render(DestinationSettingsDialog, {
				props: {
					open: true,
					account: discordAccount,
					settings: narrowedSettings,
					values: {
						channel_id: 'channel-1',
						mention_policy: 'everyone'
					},
					optionGroups: {
						discord_channels: [{ value: 'channel-1', label: '#announcements' }]
					},
					onChange: vi.fn()
				}
			});

			const trigger = screen.getByRole('button', { name: 'Mentions', exact: true });
			await expect.element(trigger).toHaveTextContent('@everyone and @here');
			await trigger.click();
			const everyoneOption = screen.getByRole('option', { name: /@everyone and @here/ });
			await expect.element(everyoneOption).toHaveAttribute('aria-disabled', 'true');
			await expect.element(everyoneOption).toHaveTextContent('Not available for this account');
			await userEventEscape();
		});
	});
});

it.each([
	{ text: '😀'.repeat(1250), bytes: 5000, invalid: false },
	{ text: '😀'.repeat(1251), bytes: 5004, invalid: true },
	{ text: 'Launch <now>', bytes: 12, invalid: true }
])(
	'shows YouTube description byte usage and validity ($bytes bytes)',
	async ({ text, bytes, invalid }) => {
		const screen = await render(DestinationSettingsDialog, {
			props: {
				open: true,
				account: youtubeAccount,
				settings: [setting('description', 'Description', { type: 'textarea' })],
				values: { description: text },
				onChange: vi.fn()
			}
		});
		await expect.element(screen.getByText(`${bytes} / 5000 bytes`, { exact: true })).toBeVisible();
		await expect
			.element(screen.getByRole('textbox', { name: 'Description', exact: true }))
			.toHaveAttribute('aria-invalid', String(invalid));
		await screen.getByRole('button', { name: 'Done', exact: true }).click();
	}
);
