import type { Samples } from './api.ts';
import { capabilityCatalog, capabilityProfiles } from './capability-catalog.ts';
import { formatFor } from './posts.ts';
import { accountByID, at, workspaceID, type SampleAccount, type Schemas } from './world.ts';

export const ready: Schemas['Decision'] = {
	advertisable: true,
	analytics_ready: true,
	connectable: true,
	discoverable: true,
	executable: true,
	observable: true,
	publishable: true,
	state: 'healthy',
	facts: {
		approval: 'approved',
		authorization: 'authorized',
		configuration: 'configured',
		control: 'enabled',
		live_certification: 'certified',
		local_test: 'passed',
		policy: 'allowed'
	}
};

const boards = [
	{ value: 'cups', label: 'Cups and mugs' },
	{ value: 'prints', label: 'Prints and linocuts' },
	{ value: 'studio', label: 'Inside the studio' }
];

const mediaKind = (pictures: number) =>
	pictures === 0 ? 'text' : pictures === 1 ? 'single_image' : 'multiple_images';

/** The rules of one account for a post with this many pictures and parts. */
function resolve(
	account: SampleAccount,
	pictures: number,
	parts: number,
	requested?: string
): Schemas['ResolvedAccountCapability'] {
	const kind = mediaKind(pictures);
	const own = capabilityCatalog.filter(({ provider }) => provider === account.platform);
	const accepts = (item: Schemas['Capability']) => item.media_shapes?.includes(kind) ?? false;
	const usual = formatFor(account.platform, pictures, parts);
	const format =
		own.find((item) => item.output_profile === requested && accepts(item)) ??
		own.find(
			(item) => item.output_profile === usual.output_profile && item.profile === usual.profile
		) ??
		own[0];
	const compatible = accepts(format);
	const settings = (format.settings ?? []).filter(
		(setting) => !setting.media_shapes || setting.media_shapes.includes(kind)
	);
	const message = 'Add a picture to post here';
	return {
		...format,
		account_id: account.id,
		posting_as: account.username,
		compatible,
		settings,
		setting_groups: [...Map.groupBy(settings, ({ group }) => group)].map(([key, grouped]) => ({
			key,
			settings: grouped
		})),
		available_formats: [...new Map(own.map((item) => [item.output_profile, item])).values()].map(
			(item) => ({
				output_profile: item.output_profile,
				profile: item.profile,
				label: item.label,
				compatible: own.some(
					(other) => other.output_profile === item.output_profile && accepts(other)
				)
			})
		),
		active_constraints: {
			creation_preset: 'post',
			intent: 'post',
			// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- The contract names this field.
			input_media_shape: kind,
			// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- The contract names this field.
			media_shape: kind,
			media: format.media,
			segment_count: parts,
			text_limit: format.text_limit
		},
		...(account.platform === 'pinterest' && { dynamic_options: { pinterest_boards: boards } }),
		format_selection_required: false,
		segment_strategy: 'preserve',
		issues: compatible
			? []
			: [
					{
						severity: 'error',
						code: 'media_count',
						message,
						fallback_message: message,
						field: 'media',
						provider: account.platform,
						output_profile: format.output_profile,
						social_account_id: account.id
					}
				],
		immediate_readiness: ready,
		scheduled_readiness: ready
	};
}

const slot = { day: 1, clock: '18:30' };

export const composerSamples: Samples = {
	'/capabilities': { get: { capabilities: capabilityCatalog, profiles: capabilityProfiles } },
	'/capabilities/resolve': {
		post: async ({ json }) => {
			const body = await json<Schemas['ResolveCapabilitiesInputBody']>();
			return {
				accounts: (body.account_ids ?? []).flatMap((id) => {
					const account = accountByID(id);
					if (!account) return [];
					const segments = body.account_segments?.[id] ?? body.segments ?? [];
					const pictures = segments[0]?.media?.length ?? 0;
					const requested = body.requested_output_profiles?.[id];
					return [resolve(account, pictures, segments.length, requested)];
				})
			};
		}
	},
	'/accounts/{account_id}/publishing-options/{source}': {
		get: ({ params }) => ({ options: params.source === 'pinterest_boards' ? boards : [] })
	},
	'/voice-profiles': {
		get: [
			{
				id: 'sample-voice',
				name: 'Studio voice',
				is_default: true,
				assigned_account_ids: [],
				created_at: '2026-02-03T10:00:00Z',
				updated_at: '2026-05-20T10:00:00Z',
				revision: 3,
				schema_version: 1,
				workspace_id: workspaceID,
				definition: {
					identity_summary: 'Two people who make cups and prints in Lisbon.',
					traits: ['Dry humour', 'Plain words', 'Exact numbers'],
					disliked_patterns: ['Exclamation marks', 'Sales talk'],
					preferred_language: 'en'
				}
			}
		]
	},
	'/posting-schedules/next-slot': {
		get: { message: '', slot_time: at(slot.day, slot.clock) }
	},
	'/post-builder/status': { get: { rewrite: true } },
	'/publication-builds/config': { get: { available: true } },
	'/publications/preflight': {
		post: { ai_evaluated: false, findings: [], fingerprint: 'sample' }
	},
	'/workspaces/{workspace_id}/mentions': { get: [] },
	'/image-generations/config': { get: { available: false, default_model: '', models: [] } },
	'/media-generation/connection': {
		get: {
			configured: false,
			can_manage: false,
			workspace_key: false,
			server_key: false,
			provider: '',
			providers: []
		}
	}
};
