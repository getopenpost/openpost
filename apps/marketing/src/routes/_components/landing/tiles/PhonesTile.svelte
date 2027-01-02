<script lang="ts">
	import { screenshotSources, type CaptureName } from '../../../_captures';
	import ThemeImage from '../../ThemeImage.svelte';

	const PHONE_WIDTH = 640;
	const PHONE_HEIGHT = 1368;

	interface Phone {
		id: 'calendar' | 'today' | 'inbox' | 'analytics';
		capture: CaptureName;
		alt: string;
		sizes: string;
	}

	const phones: readonly Phone[] = [
		{
			id: 'calendar',
			capture: 'mobile-phone-calendar',
			alt: 'Posts calendar in the OpenPost mobile app, showing scheduled posts by day',
			sizes: '(min-width: 60rem) 244px, (min-width: 44rem) 209px, 240px'
		},
		{
			id: 'today',
			capture: 'mobile-phone-today',
			alt: 'Today screen in the OpenPost mobile app, showing your next scheduled post and items waiting for you',
			sizes: '(min-width: 60rem) 280px, (min-width: 44rem) 241px, 244px'
		},
		{
			id: 'inbox',
			capture: 'mobile-phone-inbox',
			alt: 'Inbox screen in the OpenPost mobile app, showing unread messages and comments',
			sizes: '(min-width: 60rem) 264px, (min-width: 44rem) 209px, 240px'
		},
		{
			id: 'analytics',
			capture: 'mobile-phone-analytics',
			alt: 'Analytics screen in the OpenPost mobile app, showing visibility trends and top posts',
			sizes: '(min-width: 60rem) 244px, 240px'
		}
	];
</script>

<div class="frame">
	<div class="stage">
		{#each phones as phone (phone.id)}
			<div class="phone {phone.id}">
				<ThemeImage
					{...screenshotSources(phone.capture, phone.sizes)}
					alt={phone.alt}
					width={PHONE_WIDTH}
					height={PHONE_HEIGHT}
					loading="lazy"
				/>
			</div>
		{/each}
	</div>
</div>

<style>
	.frame {
		position: relative;
		width: 100%;
		height: 100%;
		container-type: inline-size;
	}
	.stage {
		display: flex;
		align-items: flex-start;
		justify-content: center;
		height: 100%;
		padding-inline: 1rem;
	}
	.phone {
		position: relative;
		flex: none;
		filter: drop-shadow(0 1rem 2rem color-mix(in oklab, var(--art-shade) 34%, transparent));
	}
	.phone :global(img) {
		display: block;
		width: 100%;
		height: auto;
	}
	.calendar,
	.inbox,
	.analytics {
		display: none;
	}
	.today {
		z-index: 3;
		width: clamp(15rem, 68cqi, 15.25rem);
		margin-top: 1.5rem;
		filter: drop-shadow(0 1.25rem 2.5rem color-mix(in oklab, var(--art-shade) 44%, transparent));
	}

	@container (min-width: 31rem) {
		.stage {
			gap: 1.25rem;
		}
		.today {
			width: min(15.5rem, 45cqi);
			margin-top: 1.25rem;
		}
		.inbox {
			display: block;
			z-index: 2;
			width: min(14.25rem, 41cqi);
			margin-top: 2.5rem;
		}
	}

	@container (min-width: 44rem) {
		.stage {
			gap: clamp(0.75rem, 2cqi, 1.125rem);
		}
		.calendar,
		.inbox {
			display: block;
			z-index: 1;
			width: min(13.25rem, 29cqi);
			margin-top: 2.75rem;
		}
		.today {
			width: min(15.25rem, 33.5cqi);
			margin-top: 1.25rem;
		}
	}

	@container (min-width: 60rem) {
		.stage {
			gap: clamp(0.75rem, 1.7cqi, 1.375rem);
		}
		.calendar,
		.analytics {
			display: block;
			z-index: 1;
			width: min(15.25rem, 20cqi);
			margin-top: 3rem;
		}
		.today {
			width: min(17.5rem, 23cqi);
			margin-top: 1.25rem;
		}
		.inbox {
			display: block;
			z-index: 2;
			width: min(16.5rem, 21.5cqi);
			margin-top: 2rem;
		}
	}
</style>
