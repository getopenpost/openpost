import { describe, expect, it } from 'vitest';
import {
	capabilityResolutionIsFresh,
	capabilityResponseApplies,
	hasUsableCapabilities,
	readinessNoticeMessages
} from './capability-readiness';
import type { components } from '#lib/api/types.js';
import {
	activeRequiredDestinationFields,
	requiredFieldIsMissing
} from './required-destination-fields';
import {
	composerDestinationSettings,
	invalidateDependentDestinationSettings,
	loadableDestinationOptionSources
} from './destination-options';
import { destinationMediaRequirement } from './destination-media';
import {
	composerIssues,
	isAccountSpecificIssue,
	issueConcernsAccount,
	type ValidationIssue
} from './validation';

describe('hasUsableCapabilities', () => {
	it('accepts every selected account from the previous resolve', () => {
		expect(
			hasUsableCapabilities(['account-a', 'account-b'], { 'account-a': {}, 'account-b': {} }, '')
		).toBe(true);
	});

	it('rejects a selection that still lacks an answer', () => {
		expect(hasUsableCapabilities(['account-a', 'account-b'], { 'account-a': {} }, '')).toBe(false);
	});

	it('rejects an empty selection', () => {
		expect(hasUsableCapabilities([], {}, '')).toBe(false);
	});

	it('rejects readiness after a failed refresh', () => {
		expect(
			hasUsableCapabilities(['account-a'], { 'account-a': {} }, 'Could not load readiness')
		).toBe(false);
	});
});

describe('capabilityResponseApplies', () => {
	const base = {
		requestSequence: 3,
		currentRequestSequence: 3,
		requestedSnapshot: '{"content":"a"}',
		currentSnapshot: '{"content":"a"}'
	};

	it('applies the newest answer for the current state', () => {
		expect(capabilityResponseApplies(base)).toBe(true);
	});

	it('drops a superseded request', () => {
		expect(capabilityResponseApplies({ ...base, currentRequestSequence: 4 })).toBe(false);
	});

	it('drops an answer for a state the user already changed', () => {
		expect(
			capabilityResponseApplies({
				...base,
				currentSnapshot: '{"content":"ab"}'
			})
		).toBe(false);
	});
});

describe('readinessNoticeMessages', () => {
	const label = {
		publishNow: (reason: string) => `Publish now: ${reason}`,
		schedule: (reason: string) => `Schedule: ${reason}`
	};
	const reconnect = 'Reconnect this Bluesky account and approve the required access.';

	it('says a blocker shared by both operations once', () => {
		expect(
			readinessNoticeMessages(
				{ quiet: false, reason: reconnect },
				{ quiet: false, reason: reconnect },
				label
			)
		).toEqual([reconnect]);
	});

	it('names each operation when their blockers differ', () => {
		expect(
			readinessNoticeMessages(
				{ quiet: false, reason: 'Needs approval.' },
				{ quiet: false, reason: reconnect },
				label
			)
		).toEqual(['Publish now: Needs approval.', `Schedule: ${reconnect}`]);
	});

	it('names the operation when only one is blocked', () => {
		expect(
			readinessNoticeMessages(
				{ quiet: true, reason: '' },
				{ quiet: false, reason: reconnect },
				label
			)
		).toEqual([`Schedule: ${reconnect}`]);
	});
});

describe('capabilityResolutionIsFresh', () => {
	it('accepts an applied answer for the current state', () => {
		expect(capabilityResolutionIsFresh('{"content":"a"}', '{"content":"a"}', '')).toBe(true);
	});

	it('rejects a superseded answer', () => {
		expect(capabilityResolutionIsFresh('{"content":"a"}', '{"content":"ab"}', '')).toBe(false);
	});

	it('rejects a failed refresh', () => {
		expect(capabilityResolutionIsFresh('{"content":"a"}', '{"content":"a"}', 'failed')).toBe(false);
	});
});

describe('required provider settings', () => {
	type ResolvedAccountCapability = components['schemas']['ResolvedAccountCapability'];
	type ProviderReadinessDecision = components['schemas']['Decision'];
	type SettingDefinition = components['schemas']['SettingDefinition'];

	function healthyReadiness(): ProviderReadinessDecision {
		return {
			advertisable: true,
			connectable: true,
			analytics_ready: true,
			discoverable: true,
			executable: true,
			observable: true,
			facts: {
				approval: 'approved',
				authorization: 'authorized',
				configuration: 'configured',
				control: 'enabled',
				live_certification: 'passed',
				local_test: 'passed',
				policy: 'allowed'
			},
			publishable: true,
			state: 'healthy'
		};
	}

	function capability(settings: SettingDefinition[]): ResolvedAccountCapability {
		return {
			account_id: 'youtube-1',
			content: {
				body: { required: false },
				title: { required: false },
				description: { required: false },
				alt_text: { required: false }
			},
			active_constraints: {},
			available_formats: [],
			capability_revision: 'test',
			compatible: false,
			format_selection_required: false,
			immediate_readiness: healthyReadiness(),
			intents: [],
			issues: [],
			label: 'YouTube video',
			media: {
				min_count: 1,
				max_count: 1,
				allowed_mimes: [],
				requires_public_url: false,
				requires_https_fetchable: false
			},
			media_shapes: [],
			native_scheduling: false,
			openpost_queued: true,
			output_profile: 'youtube.video',
			profile: 'long_video',
			provider: 'youtube',
			requires_app_review: false,
			requires_public_media: false,
			scheduled_readiness: healthyReadiness(),
			segment_strategy: 'join',
			setting_groups: [{ key: 'content', settings }]
		};
	}

	describe('activeRequiredDestinationFields', () => {
		it('returns every active required destination field', () => {
			const title = {
				key: 'title',
				label: 'Title',
				message_key: 'title',
				group: 'content',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: true
			} satisfies SettingDefinition;
			const strategy = {
				key: 'graduation_strategy',
				label: 'Graduation',
				message_key: 'graduation',
				group: 'distribution',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: true,
				dependencies: [{ key: 'is_trial_reel', operator: 'equals', value: true }]
			} satisfies SettingDefinition;
			const result = activeRequiredDestinationFields(
				['youtube-1'],
				{ 'youtube-1': capability([title, strategy]) },
				{ 'youtube-1': { is_trial_reel: false } }
			);
			expect(result.map((field) => field.setting.key)).toEqual(['title']);
		});

		it('includes conditional fields once their dependency is active', () => {
			const setting = {
				key: 'rights_confirmed',
				label: 'Rights confirmed',
				message_key: 'rights',
				group: 'disclosure',
				control: 'checkbox',
				type: 'boolean',
				scope: 'destination',
				required: true,
				dependencies: [{ key: 'content_posting_method', operator: 'equals', value: 'DIRECT_POST' }]
			} satisfies SettingDefinition;
			const result = activeRequiredDestinationFields(
				['youtube-1'],
				{ 'youtube-1': capability([setting]) },
				{ 'youtube-1': { content_posting_method: 'DIRECT_POST' } }
			);
			expect(result).toHaveLength(1);
			expect(requiredFieldIsMissing(setting, { rights_confirmed: false })).toBe(true);
			expect(requiredFieldIsMissing(setting, { rights_confirmed: true })).toBe(false);
		});
	});
});

describe('provider setting options', () => {
	type SettingDefinition = components['schemas']['SettingDefinition'];

	function setting(key: string, optionsSource: string, unavailableReason = ''): SettingDefinition {
		return {
			key,
			message_key: `publishing.setting.${key.replaceAll('_', '.')}`,
			label: key,
			group: 'distribution',
			control: 'remote_picker',
			type: 'select',
			scope: 'destination',
			intents: ['post'],
			output_profiles: ['x.post'],
			media_shapes: ['text'],
			required: false,
			required_policy: 'never',
			options_source: optionsSource,
			unavailable_reason: unavailableReason,
			constraints: {}
		};
	}

	describe('loadableDestinationOptionSources', () => {
		it('omits remote sources for unavailable account settings', () => {
			expect(
				loadableDestinationOptionSources([
					setting(
						'community_id',
						'x_communities',
						'X has not granted this account access to Community publishing options.'
					),
					setting(
						'location_id',
						'x_locations',
						'X has not granted this account access to location publishing options.'
					)
				])
			).toEqual([]);
		});
	});

	describe('composerDestinationSettings', () => {
		it('keeps YouTube settings available before a compatible video is attached', () => {
			const privacy = {
				...setting('privacy', ''),
				intents: ['short_video'],
				output_profiles: ['youtube.short']
			};
			const title = {
				...setting('title', ''),
				intents: ['short_video'],
				output_profiles: ['youtube.short']
			};
			const catalog = [
				{
					capability_revision: 'test',
					content: {},
					intents: ['short_video'],
					label: 'YouTube Short',
					media: {},
					media_shapes: ['video'],
					native_scheduling: false,
					openpost_queued: true,
					output_profile: 'youtube.short',
					profile: 'short_video',
					provider: 'youtube',
					requires_app_review: false,
					requires_public_media: false,
					settings: [privacy, title]
				}
			];

			expect(composerDestinationSettings('youtube', undefined, catalog, 'youtube.short')).toEqual([
				privacy,
				title
			]);
		});

		it('keeps an account-specific empty settings list instead of restoring generic bot fields', () => {
			expect(
				composerDestinationSettings(
					'discord',
					[],
					[
						{
							provider: 'discord',
							output_profile: 'discord.post',
							settings: [setting('channel_id', 'discord_channels')]
						}
					],
					'discord.post'
				)
			).toEqual([]);
		});
	});

	describe('paged destination options', () => {
		it('clears a child selection and invalidates its option source when a parent changes', () => {
			const board = setting('board_id', 'pinterest_boards');
			const section = {
				...setting('section_id', 'pinterest_sections'),
				dependencies: [{ key: 'board_id', operator: 'present' as const }]
			};
			const result = invalidateDependentDestinationSettings(
				[board, section],
				{ board_id: 'board-1', section_id: 'section-7' },
				'board_id',
				'board-2'
			);

			expect(result.values).toEqual({ board_id: 'board-2' });
			expect(result.optionSources).toEqual(['pinterest_sections']);
		});
	});
});

describe('media requirements', () => {
	function format(provider: string, minCount: number, allowedMimes: string[]) {
		return {
			provider,
			media: { min_count: minCount, allowed_mimes: allowedMimes }
		};
	}

	const catalog = [
		format('youtube', 1, ['video/mp4', 'video/quicktime']),
		format('instagram', 1, ['image/jpeg', 'video/mp4']),
		format('x', 0, ['image/jpeg', 'video/mp4']),
		format('linkedin', 0, ['image/jpeg']),
		format('linkedin', 2, ['image/jpeg'])
	];

	describe('destinationMediaRequirement', () => {
		it('uses the Zernio limits independently of native attachment rules', () => {
			expect(destinationMediaRequirement('tiktok', catalog, 'zernio')).toBe('media');
			expect(destinationMediaRequirement('youtube', catalog, 'zernio')).toBe('mp4');
			expect(destinationMediaRequirement('instagram', catalog, 'zernio')).toBe('media');
			expect(destinationMediaRequirement('pinterest', catalog, 'zernio')).toBe('media');
			expect(
				destinationMediaRequirement('facebook', [format('facebook', 1, ['image/jpeg'])], 'zernio')
			).toBeNull();
		});

		it('says a video-only network cannot take a text post', () => {
			expect(destinationMediaRequirement('youtube', catalog)).toBe('video');
		});

		it('says a network that needs any attachment needs media', () => {
			expect(destinationMediaRequirement('instagram', catalog)).toBe('media');
		});

		it('accepts text when at least one format allows no media', () => {
			expect(destinationMediaRequirement('x', catalog)).toBeNull();
			expect(destinationMediaRequirement('linkedin', catalog)).toBeNull();
		});

		it('makes no claim about a network missing from the catalog', () => {
			expect(destinationMediaRequirement('bluesky', catalog)).toBeNull();
		});
	});
});

describe('composer issue summaries', () => {
	function issue(overrides: Partial<ValidationIssue> = {}): ValidationIssue {
		return {
			code: 'test',
			fallback_message: 'Test issue',
			message: 'Test issue',
			severity: 'error',
			...overrides
		};
	}

	describe('composer validation placement', () => {
		it('keeps provider issues in the summary with the matching destination target', () => {
			const providerIssue = issue({
				provider: 'youtube',
				message: 'A title is required.'
			});
			expect(isAccountSpecificIssue(providerIssue)).toBe(true);
			expect(
				issueConcernsAccount(providerIssue, { accountId: 'youtube-1', provider: 'YouTube' })
			).toBe(true);
			expect(
				composerIssues(
					[],
					[providerIssue],
					[
						{
							accountId: 'youtube-1',
							provider: 'YouTube',
							label: 'Channel · YouTube'
						}
					]
				)
			).toEqual([
				expect.objectContaining({
					message: 'A title is required.',
					accountId: 'youtube-1',
					targetLabel: 'Channel · YouTube'
				})
			]);
		});

		it('counts a problem reported twice for one account once, at its exact place', () => {
			const report = {
				message: 'Add an image.',
				severity: 'error' as const,
				accountId: 'instagram-1',
				targetLabel: 'Studio · Instagram'
			};
			const first = { ...report, id: 'first', field: 'media', segmentId: 'one' };
			const second = { ...report, id: 'second', field: 'media', segmentId: 'two' };
			const vague = { ...report, id: 'vague' };
			const ids = composerIssues([], [], [], [vague, first, second]).map((entry) => entry.id);
			expect(ids).toEqual(['first', 'second']);
		});

		it('names the account for a shared media requirement instead of listing it twice', () => {
			const shared = issue({ code: 'media_required', message: 'Add an image.' });
			const targeted = {
				id: 'instagram',
				message: 'Add an image.',
				severity: 'error' as const,
				accountId: 'instagram-1',
				targetLabel: 'Studio · Instagram'
			};
			expect(composerIssues([], [shared], [], [targeted])).toEqual([
				expect.objectContaining({ accountId: 'instagram-1' })
			]);
		});

		it('keeps the same provider failure attached to each affected destination', () => {
			const providerIssue = issue({
				provider: 'x',
				field: 'body',
				segment_id: 'segment-2',
				message: 'Text is too long.'
			});

			expect(
				composerIssues(
					[],
					[providerIssue],
					[
						{ accountId: 'x-1', provider: 'x', label: '@one · X' },
						{ accountId: 'x-2', provider: 'x', label: '@two · X' }
					]
				)
			).toEqual([
				expect.objectContaining({
					accountId: 'x-1',
					targetLabel: '@one · X',
					field: 'body',
					segmentId: 'segment-2'
				}),
				expect.objectContaining({ accountId: 'x-2', targetLabel: '@two · X' })
			]);
		});

		const youtube = { accountId: 'youtube-1', provider: 'youtube', label: 'Channel · YouTube' };
		const instagram = { accountId: 'ig-1', provider: 'instagram', label: 'Studio · Instagram' };
		const second = { accountId: 'ig-2', provider: 'instagram', label: 'Personal · Instagram' };
		const missingVideo = (account: typeof youtube) =>
			issue({
				code: 'media_required',
				provider: account.provider,
				social_account_id: account.accountId,
				field: 'media',
				message: 'Add a video.'
			});

		it('asks once for a video that every account needs', () => {
			const issues = composerIssues(
				[],
				[missingVideo(youtube), missingVideo(instagram)],
				[youtube, instagram]
			);
			expect(issues).toEqual([
				expect.objectContaining({ message: 'Add a video.', severity: 'error', place: 'text' })
			]);
			expect(issues[0].accountId).toBeUndefined();
		});

		it('names the only account that lacks a video, also beside one of the same network', () => {
			expect(composerIssues([], [missingVideo(instagram)], [youtube, instagram, second])).toEqual([
				expect.objectContaining({
					message: 'Add a video.',
					accountId: 'ig-1',
					targetLabel: 'Studio · Instagram',
					field: 'media'
				})
			]);
		});

		it('deduplicates targeted capability blockers against matching server validation issues', () => {
			const capabilityBlocker = {
				id: 'capability-ig-1-0-media_count-too-many',
				message: 'Instagram carousel supports at most 20 media items.',
				severity: 'error' as const,
				code: 'media_count',
				accountId: 'ig-1',
				targetLabel: '@openpost · Instagram',
				provider: 'instagram'
			};
			const serverIssue = issue({
				code: 'media_count',
				provider: 'instagram',
				message: 'Instagram carousel supports at most 20 media items.'
			});

			const merged = composerIssues(
				[],
				[serverIssue],
				[{ accountId: 'ig-1', provider: 'instagram', label: '@openpost · Instagram' }],
				[capabilityBlocker]
			);
			expect(merged).toHaveLength(1);
			expect(merged[0]).toEqual(
				expect.objectContaining({
					code: 'media_count',
					accountId: 'ig-1',
					targetLabel: '@openpost · Instagram',
					message: 'Instagram carousel supports at most 20 media items.'
				})
			);
		});
	});
});
