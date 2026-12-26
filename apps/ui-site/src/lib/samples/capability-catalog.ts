import type { components } from '@openpost/api-contract';

/**
 * What the sample accounts' networks accept, copied from the server's catalogue
 * (`apps/server/internal/capabilities`) without video formats and rarely used settings.
 */
export const capabilityCatalog: components['schemas']['Capability'][] = [
	{
		provider: 'bluesky',
		profile: 'short_text',
		output_profile: 'bluesky.post',
		intents: ['post'],
		media_shapes: ['text'],
		label: 'Bluesky post',
		validation_categories: ['media_count', 'mime'],
		text_limit: 300,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 0,
			allowed_mimes: null,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'languages',
				message_key: 'publishing.setting.languages',
				label: 'Languages',
				group: 'content',
				control: 'language',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'bluesky',
		profile: 'thread',
		output_profile: 'bluesky.thread',
		intents: ['thread'],
		media_shapes: ['single_image', 'multiple_images', 'video', 'text', 'link'],
		label: 'Bluesky thread',
		validation_categories: ['media_count', 'mime', 'duration'],
		text_limit: 300,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			video_exclusive: true,
			min_count: 0,
			max_count: 10,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4'],
			max_duration_seconds: 600,
			max_size_bytes: 300000000,
			max_image_size_bytes: 2000000,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'languages',
				message_key: 'publishing.setting.languages',
				label: 'Languages',
				group: 'content',
				control: 'language',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				media_shapes: ['single_image', 'multiple_images', 'video'],
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'bluesky',
		profile: 'link_share',
		output_profile: 'bluesky.post',
		intents: ['post'],
		media_shapes: ['link'],
		label: 'Bluesky link',
		validation_categories: ['media_count', 'mime'],
		text_limit: 300,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 0,
			allowed_mimes: null,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'languages',
				message_key: 'publishing.setting.languages',
				label: 'Languages',
				group: 'content',
				control: 'language',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'bluesky',
		profile: 'image_post',
		output_profile: 'bluesky.post',
		intents: ['post'],
		media_shapes: ['single_image', 'multiple_images'],
		label: 'Bluesky images',
		validation_categories: ['media_count', 'mime'],
		text_limit: 300,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 1,
			max_count: 10,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
			max_size_bytes: 300000000,
			max_image_size_bytes: 2000000,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'languages',
				message_key: 'publishing.setting.languages',
				label: 'Languages',
				group: 'content',
				control: 'language',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'mastodon',
		profile: 'short_text',
		output_profile: 'mastodon.post',
		intents: ['post'],
		media_shapes: ['text'],
		label: 'Mastodon post',
		validation_categories: ['media_count', 'mime'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 0,
			allowed_mimes: null,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'visibility',
				message_key: 'publishing.setting.visibility',
				label: 'Visibility',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: ['public', 'unlisted', 'private', 'direct']
			},
			{
				key: 'spoiler_text',
				message_key: 'publishing.setting.spoiler.text',
				label: 'Content warning',
				group: 'content',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'sensitive',
				message_key: 'publishing.setting.sensitive',
				label: 'Sensitive media',
				group: 'content',
				control: 'boolean',
				type: 'boolean',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'language',
				message_key: 'publishing.setting.language',
				label: 'Language',
				group: 'content',
				control: 'language',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				help: 'BCP 47 language tag.'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'mastodon',
		profile: 'thread',
		output_profile: 'mastodon.thread',
		intents: ['thread'],
		media_shapes: ['single_image', 'multiple_images', 'video', 'mixed_media', 'text', 'link'],
		label: 'Mastodon thread',
		validation_categories: ['media_count', 'mime'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 4,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4'],
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'visibility',
				message_key: 'publishing.setting.visibility',
				label: 'Visibility',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: ['public', 'unlisted', 'private', 'direct']
			},
			{
				key: 'spoiler_text',
				message_key: 'publishing.setting.spoiler.text',
				label: 'Content warning',
				group: 'content',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'sensitive',
				message_key: 'publishing.setting.sensitive',
				label: 'Sensitive media',
				group: 'content',
				control: 'boolean',
				type: 'boolean',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'language',
				message_key: 'publishing.setting.language',
				label: 'Language',
				group: 'content',
				control: 'language',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				help: 'BCP 47 language tag.'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				media_shapes: ['single_image', 'multiple_images', 'video', 'mixed_media'],
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'mastodon',
		profile: 'link_share',
		output_profile: 'mastodon.post',
		intents: ['post'],
		media_shapes: ['link'],
		label: 'Mastodon link',
		validation_categories: ['media_count', 'mime'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 0,
			allowed_mimes: null,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'visibility',
				message_key: 'publishing.setting.visibility',
				label: 'Visibility',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: ['public', 'unlisted', 'private', 'direct']
			},
			{
				key: 'spoiler_text',
				message_key: 'publishing.setting.spoiler.text',
				label: 'Content warning',
				group: 'content',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'sensitive',
				message_key: 'publishing.setting.sensitive',
				label: 'Sensitive media',
				group: 'content',
				control: 'boolean',
				type: 'boolean',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'language',
				message_key: 'publishing.setting.language',
				label: 'Language',
				group: 'content',
				control: 'language',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				help: 'BCP 47 language tag.'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'mastodon',
		profile: 'image_post',
		output_profile: 'mastodon.post',
		intents: ['post'],
		media_shapes: ['single_image', 'multiple_images', 'video', 'mixed_media'],
		label: 'Mastodon media',
		validation_categories: ['media_count', 'mime'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 1,
			max_count: 4,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4'],
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'visibility',
				message_key: 'publishing.setting.visibility',
				label: 'Visibility',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: ['public', 'unlisted', 'private', 'direct']
			},
			{
				key: 'spoiler_text',
				message_key: 'publishing.setting.spoiler.text',
				label: 'Content warning',
				group: 'content',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'sensitive',
				message_key: 'publishing.setting.sensitive',
				label: 'Sensitive media',
				group: 'content',
				control: 'boolean',
				type: 'boolean',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'language',
				message_key: 'publishing.setting.language',
				label: 'Language',
				group: 'content',
				control: 'language',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				help: 'BCP 47 language tag.'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'threads',
		profile: 'short_text',
		output_profile: 'threads.post',
		intents: ['post'],
		media_shapes: ['text'],
		label: 'Threads post',
		validation_categories: ['media_count', 'mime'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 0,
			allowed_mimes: null,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'reply_control',
				message_key: 'publishing.setting.reply.control',
				label: 'Who can reply',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: [
					'everyone',
					'accounts_you_follow',
					'mentioned_only',
					'parent_post_author_only',
					'followers_only'
				]
			},
			{
				key: 'topic_tag',
				message_key: 'publishing.setting.topic.tag',
				label: 'Topic',
				group: 'distribution',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'location_id',
				message_key: 'publishing.setting.location.id',
				label: 'Location',
				group: 'media_accessibility',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options_source: 'threads_locations'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'threads',
		profile: 'thread',
		output_profile: 'threads.thread',
		intents: ['thread'],
		media_shapes: ['single_image', 'multiple_images', 'video', 'mixed_media', 'text', 'link'],
		label: 'Threads thread',
		validation_categories: ['media_count', 'mime', 'public_url'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: true,
		media: {
			min_count: 0,
			max_count: 10,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'],
			requires_public_url: true,
			requires_https_fetchable: true
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'reply_control',
				message_key: 'publishing.setting.reply.control',
				label: 'Who can reply',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: [
					'everyone',
					'accounts_you_follow',
					'mentioned_only',
					'parent_post_author_only',
					'followers_only'
				]
			},
			{
				key: 'topic_tag',
				message_key: 'publishing.setting.topic.tag',
				label: 'Topic',
				group: 'distribution',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'location_id',
				message_key: 'publishing.setting.location.id',
				label: 'Location',
				group: 'media_accessibility',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options_source: 'threads_locations'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				media_shapes: ['single_image', 'multiple_images', 'mixed_media'],
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'threads',
		profile: 'link_share',
		output_profile: 'threads.post',
		intents: ['post'],
		media_shapes: ['link'],
		label: 'Threads link',
		validation_categories: ['media_count', 'mime'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 0,
			allowed_mimes: null,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'reply_control',
				message_key: 'publishing.setting.reply.control',
				label: 'Who can reply',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: [
					'everyone',
					'accounts_you_follow',
					'mentioned_only',
					'parent_post_author_only',
					'followers_only'
				]
			},
			{
				key: 'topic_tag',
				message_key: 'publishing.setting.topic.tag',
				label: 'Topic',
				group: 'distribution',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'location_id',
				message_key: 'publishing.setting.location.id',
				label: 'Location',
				group: 'media_accessibility',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options_source: 'threads_locations'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'threads',
		profile: 'image_post',
		output_profile: 'threads.post',
		intents: ['post'],
		media_shapes: ['single_image'],
		label: 'Threads media',
		validation_categories: ['media_count', 'mime', 'public_url'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: true,
		media: {
			min_count: 1,
			max_count: 1,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp'],
			requires_public_url: true,
			requires_https_fetchable: true
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'reply_control',
				message_key: 'publishing.setting.reply.control',
				label: 'Who can reply',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: [
					'everyone',
					'accounts_you_follow',
					'mentioned_only',
					'parent_post_author_only',
					'followers_only'
				]
			},
			{
				key: 'topic_tag',
				message_key: 'publishing.setting.topic.tag',
				label: 'Topic',
				group: 'distribution',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'location_id',
				message_key: 'publishing.setting.location.id',
				label: 'Location',
				group: 'media_accessibility',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options_source: 'threads_locations'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'threads',
		profile: 'carousel',
		output_profile: 'threads.carousel',
		intents: ['post'],
		media_shapes: ['single_image', 'multiple_images', 'video', 'mixed_media'],
		label: 'Threads carousel',
		validation_categories: ['media_count', 'mime', 'public_url'],
		text_limit: 500,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: true,
		media: {
			min_count: 2,
			max_count: 20,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'],
			requires_public_url: true,
			requires_https_fetchable: true
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'reply_control',
				message_key: 'publishing.setting.reply.control',
				label: 'Who can reply',
				group: 'conversation',
				control: 'select',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options: [
					'everyone',
					'accounts_you_follow',
					'mentioned_only',
					'parent_post_author_only',
					'followers_only'
				]
			},
			{
				key: 'topic_tag',
				message_key: 'publishing.setting.topic.tag',
				label: 'Topic',
				group: 'distribution',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'location_id',
				message_key: 'publishing.setting.location.id',
				label: 'Location',
				group: 'media_accessibility',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options_source: 'threads_locations'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				media_shapes: ['single_image', 'multiple_images', 'mixed_media'],
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'facebook',
		profile: 'short_text',
		output_profile: 'facebook.post',
		intents: ['post'],
		media_shapes: ['text'],
		label: 'Facebook Page post',
		validation_categories: ['media_count', 'mime', 'thumbnail'],
		text_limit: 63206,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 0,
			allowed_mimes: null,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'first_comment',
				message_key: 'publishing.setting.first.comment',
				label: 'First comment',
				group: 'conversation',
				control: 'follow_up',
				type: 'textarea',
				scope: 'segment',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'facebook',
		profile: 'link_share',
		output_profile: 'facebook.post',
		intents: ['post'],
		media_shapes: ['link'],
		label: 'Facebook Page link',
		validation_categories: ['media_count', 'mime', 'thumbnail'],
		text_limit: 63206,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 0,
			max_count: 0,
			allowed_mimes: null,
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'first_comment',
				message_key: 'publishing.setting.first.comment',
				label: 'First comment',
				group: 'conversation',
				control: 'follow_up',
				type: 'textarea',
				scope: 'segment',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'facebook',
		profile: 'image_post',
		output_profile: 'facebook.photo',
		intents: ['post'],
		media_shapes: ['single_image'],
		label: 'Facebook Page photo',
		validation_categories: ['media_count', 'mime', 'thumbnail'],
		text_limit: 63206,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 1,
			max_count: 1,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp'],
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'first_comment',
				message_key: 'publishing.setting.first.comment',
				label: 'First comment',
				group: 'conversation',
				control: 'follow_up',
				type: 'textarea',
				scope: 'segment',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'facebook',
		profile: 'carousel',
		output_profile: 'facebook.carousel',
		intents: ['post'],
		media_shapes: ['single_image', 'multiple_images'],
		label: 'Facebook multi-photo',
		validation_categories: ['media_count', 'mime', 'thumbnail'],
		text_limit: 63206,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: false,
		media: {
			min_count: 2,
			max_count: 10,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp'],
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'first_comment',
				message_key: 'publishing.setting.first.comment',
				label: 'First comment',
				group: 'conversation',
				control: 'follow_up',
				type: 'textarea',
				scope: 'segment',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'facebook',
		profile: 'story',
		output_profile: 'facebook.story',
		intents: ['story'],
		media_shapes: ['single_image', 'video'],
		label: 'Facebook Page Story',
		validation_categories: ['media_count', 'mime', 'thumbnail', 'app_review'],
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: true,
		requires_public_media: false,
		media: {
			min_count: 1,
			max_count: 1,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'],
			requires_public_url: false,
			requires_https_fetchable: false
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'first_comment',
				message_key: 'publishing.setting.first.comment',
				label: 'First comment',
				group: 'conversation',
				control: 'follow_up',
				type: 'textarea',
				scope: 'segment',
				required: false,
				required_policy: 'never'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'instagram',
		profile: 'image_post',
		output_profile: 'instagram.feed',
		intents: ['post'],
		media_shapes: ['single_image'],
		label: 'Instagram feed',
		validation_categories: ['media_count', 'mime', 'public_url'],
		text_limit: 2200,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: true,
		media: {
			min_count: 1,
			max_count: 1,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp'],
			requires_public_url: true,
			requires_https_fetchable: true
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false, max_length: 1000 }
		},
		settings: [
			{
				key: 'collaborators',
				message_key: 'publishing.setting.collaborators',
				label: 'Collaborators',
				group: 'media_accessibility',
				control: 'user_picker',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				constraints: { max_items: 3 }
			},
			{
				key: 'location_id',
				message_key: 'publishing.setting.location.id',
				label: 'Location',
				group: 'media_accessibility',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options_source: 'instagram_locations'
			},
			{
				key: 'first_comment',
				message_key: 'publishing.setting.first.comment',
				label: 'First comment',
				group: 'conversation',
				control: 'follow_up',
				type: 'textarea',
				scope: 'segment',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				required: false,
				required_policy: 'never',
				constraints: { max_length: 1000 },
				help: 'Instagram accepts alt text up to 1000 characters.'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'instagram',
		profile: 'carousel',
		output_profile: 'instagram.carousel',
		intents: ['post'],
		media_shapes: ['single_image', 'multiple_images', 'video', 'mixed_media'],
		label: 'Instagram carousel',
		validation_categories: ['media_count', 'mime', 'public_url'],
		text_limit: 2200,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: false,
		requires_public_media: true,
		media: {
			min_count: 2,
			max_count: 20,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'],
			requires_public_url: true,
			requires_https_fetchable: true
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false, max_length: 1000 }
		},
		settings: [
			{
				key: 'collaborators',
				message_key: 'publishing.setting.collaborators',
				label: 'Collaborators',
				group: 'media_accessibility',
				control: 'user_picker',
				type: 'tags',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				constraints: { max_items: 3 }
			},
			{
				key: 'location_id',
				message_key: 'publishing.setting.location.id',
				label: 'Location',
				group: 'media_accessibility',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options_source: 'instagram_locations'
			},
			{
				key: 'first_comment',
				message_key: 'publishing.setting.first.comment',
				label: 'First comment',
				group: 'conversation',
				control: 'follow_up',
				type: 'textarea',
				scope: 'segment',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				media_shapes: ['single_image', 'multiple_images', 'mixed_media'],
				required: false,
				required_policy: 'never',
				constraints: { max_length: 1000 },
				help: 'Instagram accepts alt text up to 1000 characters.'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'instagram',
		profile: 'story',
		output_profile: 'instagram.story',
		intents: ['story'],
		media_shapes: ['single_image', 'video'],
		label: 'Instagram Story',
		validation_categories: ['media_count', 'mime', 'public_url', 'app_review'],
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: true,
		requires_public_media: true,
		media: {
			min_count: 1,
			max_count: 1,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'],
			requires_public_url: true,
			requires_https_fetchable: true
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'location_id',
				message_key: 'publishing.setting.location.id',
				label: 'Location',
				group: 'media_accessibility',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				options_source: 'instagram_locations'
			},
			{
				key: 'first_comment',
				message_key: 'publishing.setting.first.comment',
				label: 'First comment',
				group: 'conversation',
				control: 'follow_up',
				type: 'textarea',
				scope: 'segment',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'media_accessibility',
				control: 'alt_text',
				type: 'textarea',
				scope: 'media_item',
				media_shapes: ['single_image'],
				required: false,
				required_policy: 'never',
				constraints: { max_length: 1000 },
				help: 'Instagram accepts alt text up to 1000 characters.'
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'pinterest',
		profile: 'image_post',
		output_profile: 'pinterest.post',
		intents: ['post'],
		media_shapes: ['single_image'],
		label: 'Pinterest Pin',
		validation_categories: ['media_count', 'mime', 'public_url', 'app_review'],
		text_limit: 800,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: true,
		requires_public_media: true,
		media: {
			min_count: 1,
			max_count: 1,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp'],
			max_size_bytes: 20971520,
			requires_public_url: true,
			requires_https_fetchable: true
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'board_id',
				message_key: 'publishing.setting.board.id',
				label: 'Board',
				group: 'content',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: true,
				required_policy: 'always',
				options_source: 'pinterest_boards'
			},
			{
				key: 'pin_title',
				message_key: 'publishing.setting.pin.title',
				label: 'Pin title',
				group: 'content',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				constraints: { max_length: 100 }
			},
			{
				key: 'destination_link',
				message_key: 'publishing.setting.destination.link',
				label: 'Destination link',
				group: 'content',
				control: 'url',
				type: 'url',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'content',
				control: 'long_text',
				type: 'textarea',
				scope: 'media_item',
				required: false,
				required_policy: 'never',
				constraints: { max_length: 500 }
			}
		],
		capability_revision: '2026-09-26.1'
	},
	{
		provider: 'pinterest',
		profile: 'carousel',
		output_profile: 'pinterest.carousel',
		intents: ['post'],
		media_shapes: ['single_image', 'multiple_images'],
		label: 'Pinterest multi-image Pin',
		validation_categories: ['media_count', 'mime', 'public_url', 'app_review'],
		text_limit: 800,
		native_scheduling: false,
		openpost_queued: true,
		requires_app_review: true,
		requires_public_media: true,
		media: {
			min_count: 2,
			max_count: 5,
			allowed_mimes: ['image/jpeg', 'image/png', 'image/webp'],
			max_size_bytes: 20971520,
			requires_public_url: true,
			requires_https_fetchable: true
		},
		content: {
			body: { required: false },
			title: { required: false },
			description: { required: false },
			alt_text: { required: false }
		},
		settings: [
			{
				key: 'board_id',
				message_key: 'publishing.setting.board.id',
				label: 'Board',
				group: 'content',
				control: 'remote_picker',
				type: 'select',
				scope: 'destination',
				required: true,
				required_policy: 'always',
				options_source: 'pinterest_boards'
			},
			{
				key: 'pin_title',
				message_key: 'publishing.setting.pin.title',
				label: 'Pin title',
				group: 'content',
				control: 'text',
				type: 'text',
				scope: 'destination',
				required: false,
				required_policy: 'never',
				constraints: { max_length: 100 }
			},
			{
				key: 'destination_link',
				message_key: 'publishing.setting.destination.link',
				label: 'Destination link',
				group: 'content',
				control: 'url',
				type: 'url',
				scope: 'destination',
				required: false,
				required_policy: 'never'
			},
			{
				key: 'alt_text',
				message_key: 'publishing.setting.alt.text',
				label: 'Alt text',
				group: 'content',
				control: 'long_text',
				type: 'textarea',
				scope: 'media_item',
				required: false,
				required_policy: 'never',
				constraints: { max_length: 500 }
			}
		],
		capability_revision: '2026-09-26.1'
	}
];

export const capabilityProfiles: components['schemas']['Profile'][] = [
	{
		key: 'short_text',
		name: 'Short text',
		description: 'Fast text-first posts for timelines and feeds.'
	},
	{ key: 'thread', name: 'Thread', description: 'Ordered multi-segment posts and reply chains.' },
	{
		key: 'link_share',
		name: 'Link share',
		description: 'URL-driven posts with platform link metadata.'
	},
	{
		key: 'image_post',
		name: 'Image post',
		description: 'Single image or simple media feed posts.'
	},
	{ key: 'carousel', name: 'Carousel', description: 'Multi-image or mixed media swipes.' },
	{ key: 'story', name: 'Story', description: 'Ephemeral vertical story publishing.' },
	{
		key: 'short_video',
		name: 'Short video',
		description: 'Reels, Shorts, TikTok, and short-form video.'
	},
	{
		key: 'long_video',
		name: 'Long video',
		description: 'YouTube and feed video uploads with metadata.'
	}
];
