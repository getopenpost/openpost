<!-- A direct message that waits. The conversation has what came before it, so it opens there. -->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatActivityTime } from '#lib/relative-time.ts';
	import type { WaitingConversation } from './needs-you.ts';

	let { conversation, now }: { conversation: WaitingConversation; now: number } = $props();

	const name = $derived(
		conversation.counterpart_name || conversation.counterpart_handle || m.common_untitled_user()
	);
	const href = $derived(
		resolveAppPath(`/inbox/messages?conversation=${encodeURIComponent(conversation.id)}`)
	);
</script>

<div class="flex items-start gap-3">
	<SocialAccountAvatar
		{name}
		platform={conversation.platform}
		avatarUrl={conversation.counterpart_avatar_url}
		handle={conversation.counterpart_handle}
	/>
	<div class="min-w-0 flex-1">
		<p class="flex min-w-0 items-baseline gap-2 text-sm">
			<a {href} class="truncate font-medium hover:underline" dir="auto">{name}</a>
			<span class="shrink-0 text-[0.8125rem] text-muted-foreground"
				>{formatActivityTime(conversation.last_message_at || conversation.created_at, now)}</span
			>
			{#if conversation.follow_up_at}<span class="shrink-0 text-[0.8125rem] text-muted-foreground"
					>· {m.engagement_follow_up_filter()}</span
				>{/if}
		</p>
		<p class="line-clamp-3 text-ui-start text-sm [overflow-wrap:anywhere]" dir="auto">
			{conversation.last_message_preview || m.people_attachment()}
		</p>
		<p class="text-[0.8125rem] text-muted-foreground">{m.feedback_message()}</p>
	</div>
	<Button variant="outline" size="sm" {href} aria-label={m.today_reply_to({ name })}
		>{m.engagement_reply()}</Button
	>
</div>
