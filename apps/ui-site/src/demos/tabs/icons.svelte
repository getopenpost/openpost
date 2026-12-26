<script lang="ts">
	import * as Tabs from '@openpost/ui/components/tabs';
	import AtSign from '@lucide/svelte/icons/at-sign';
	import MessageCircle from '@lucide/svelte/icons/message-circle';
	import Star from '@lucide/svelte/icons/star';
</script>

<Tabs.Root value="comments">
	<Tabs.List aria-label="Inbox">
		<Tabs.Trigger value="comments"><MessageCircle />Comments</Tabs.Trigger>
		<Tabs.Trigger value="reviews" disabled><Star />Reviews</Tabs.Trigger>
		<Tabs.Trigger value="mentions"><AtSign />Mentions</Tabs.Trigger>
	</Tabs.List>
</Tabs.Root>
