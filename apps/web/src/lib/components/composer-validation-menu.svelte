<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import * as Popover from '@openpost/ui/components/popover';
	import { cn } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { DraftCheck } from './compose/preflight.svelte';
	import { isTextLimitIssue, type ComposerIssue } from './compose/validation';

	interface Props {
		issues: ComposerIssue[];
		check: DraftCheck;
		onCheck?: () => Promise<void>;
		class?: string;
		onSelect?: (issue: ComposerIssue) => void;
		onShorten?: (issue: ComposerIssue) => void | Promise<void>;
		shorteningIssueId?: string | null;
	}

	let {
		issues,
		check,
		onCheck,
		class: className = '',
		onSelect,
		onShorten,
		shorteningIssueId = null
	}: Props = $props();
	let open = $state(false);
	let selectingIssue = $state(false);
	const menuId = $props.id();
	const rowClass =
		'group/issue flex min-h-11 w-full items-start gap-2 rounded-md px-2 py-2 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-9';
	const groups = $derived(
		[
			{
				severity: 'error' as const,
				label: m.compose_checks_blocking(),
				issues: issues.filter((issue) => issue.severity === 'error')
			},
			{
				severity: 'warning' as const,
				label: m.compose_checks_optional(),
				issues: issues.filter((issue) => issue.severity !== 'error')
			}
		].filter((group) => group.issues.length > 0)
	);
	const hasErrors = $derived(issues.some((issue) => issue.severity === 'error'));

	function hasTarget(issue: ComposerIssue): boolean {
		return Boolean(
			issue.accountId ||
			issue.segmentId ||
			issue.scopeId ||
			issue.field ||
			issue.mediaId ||
			issue.place
		);
	}

	function selectIssue(issue: ComposerIssue) {
		selectingIssue = true;
		open = false;
		onSelect?.(issue);
	}
</script>

{#if issues.length || onCheck}
	<Popover.Root
		bind:open
		onOpenChange={(next) => {
			if (next && !issues.length) void onCheck?.();
		}}
	>
		<Tip label={issues.length ? '' : m.compose_check_draft()} disabled={open}>
			{#snippet trigger(tipProps)}
				<Popover.Trigger {...tipProps}>
					{#snippet child({ props })}
						<Button
							{...props}
							type="button"
							variant="ghost"
							size="sm"
							class={cn(
								'min-h-9 max-w-full shrink-0 gap-1.5 [@media(pointer:coarse)]:min-h-11',
								!issues.length
									? 'size-9 p-0 text-muted-foreground max-md:size-11'
									: hasErrors
										? 'text-action-destructive-foreground hover:text-action-destructive-foreground'
										: 'text-warning-foreground hover:text-warning-foreground',
								className
							)}
							aria-label={issues.length
								? `${m.compose_check_before_publishing()} (${issues.length})`
								: m.compose_check_draft()}
							data-testid={issues.length ? 'composer-validation-control' : 'composer-check-draft'}
						>
							{#if issues.length}
								<ProtectedIcon icon="warning" class="size-4 shrink-0" />
								<span class="sm:hidden">{issues.length}</span>
								<span class="hidden sm:inline"
									>{m.compose_issue_count({ count: issues.length })}</span
								>
							{:else}
								<ThemeIcon role="check" class="size-4 shrink-0" />
							{/if}
						</Button>
					{/snippet}
				</Popover.Trigger>
			{/snippet}
		</Tip>
		<Popover.Content
			onCloseAutoFocus={(event) => {
				if (selectingIssue) {
					event.preventDefault();
					selectingIssue = false;
				}
			}}
			class="w-80 max-w-[calc(100vw-1rem)] p-0"
			align="start"
		>
			<div class="flex items-center justify-between gap-2 px-3 py-2.5">
				<div>
					<p class="text-sm font-medium">{m.compose_check_before_publishing()}</p>
					<p role="status" class="text-xs text-muted-foreground">
						{#if check.pending}
							{m.compose_checking_draft()}
						{:else if check.failed}
							{m.compose_check_failed()}
						{:else if check.result && !check.result.ai_evaluated}
							{m.compose_check_basic()}
						{:else if check.result}
							{m.compose_check_clear()}
						{/if}
					</p>
				</div>
				{#if onCheck && !check.pending && !check.result}
					<Button
						type="button"
						variant="secondary"
						size="sm"
						class="shrink-0 [@media(pointer:coarse)]:min-h-11"
						onclick={() => void onCheck?.()}
					>
						{check.failed ? m.common_retry() : m.compose_check_draft()}
					</Button>
				{/if}
			</div>
			{#if issues.length}
				<div class="max-h-[min(26rem,60dvh)] space-y-1 overflow-y-auto border-t p-1.5">
					{#each groups as group (group.severity)}
						<section aria-labelledby="{menuId}-{group.severity}">
							<h3
								id="{menuId}-{group.severity}"
								class="flex items-center gap-1.5 px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground"
							>
								<ProtectedIcon
									icon={group.severity}
									class={cn(
										'size-3.5 shrink-0',
										group.severity === 'error'
											? 'text-action-destructive-foreground'
											: 'text-warning-foreground'
									)}
								/>
								{group.label}
							</h3>
							<ul>
								{#each group.issues as issue (issue.id)}
									{@const canJump = Boolean(onSelect && hasTarget(issue))}
									<li class="text-sm leading-5">
										{#snippet issueContent()}
											<span class="min-w-0 flex-1">
												<span class="block text-pretty">{issue.message}</span>
												{#if issue.targetLabel}
													<span class="block truncate text-xs text-muted-foreground"
														>{issue.targetLabel}</span
													>
												{/if}
												{#if issue.recoveryHref}
													<span
														class="mt-0.5 block text-xs font-medium underline underline-offset-2"
														>{m.compose_recovery_open_account()}</span
													>
												{/if}
											</span>
											{#if issue.recoveryHref || canJump}
												<ThemeIcon
													role="chevron-right"
													class="mt-0.5 size-4 shrink-0 text-muted-foreground opacity-50 transition-opacity group-hover/issue:opacity-100 group-focus-visible/issue:opacity-100"
												/>
											{/if}
										{/snippet}
										{#if issue.recoveryHref}
											<a href={issue.recoveryHref} class={rowClass}>
												{@render issueContent()}
											</a>
										{:else if canJump}
											<button
												type="button"
												class={rowClass}
												onclick={() => selectIssue(issue)}
												aria-label={`${m.common_edit()}: ${issue.targetLabel ? `${issue.targetLabel}: ` : ''}${issue.message}`}
											>
												{@render issueContent()}
											</button>
										{:else}
											<div class="flex gap-2 px-2 py-2">{@render issueContent()}</div>
										{/if}
										{#if onShorten && isTextLimitIssue(issue)}
											<div class="px-2 pb-2">
												<Button
													type="button"
													variant="secondary"
													size="sm"
													class="min-h-11 md:min-h-8"
													disabled={shorteningIssueId !== null}
													aria-busy={shorteningIssueId === issue.id}
													onclick={() => void onShorten(issue)}
												>
													<ThemeIcon role="sparkles" class="size-3.5" />
													{shorteningIssueId === issue.id
														? m.compose_shortening()
														: m.compose_shorten_with_ai()}
												</Button>
											</div>
										{/if}
									</li>
								{/each}
							</ul>
						</section>
					{/each}
				</div>
			{/if}
		</Popover.Content>
	</Popover.Root>
{/if}
