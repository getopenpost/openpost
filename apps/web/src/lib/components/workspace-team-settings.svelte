<script lang="ts">
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Avatar from '@openpost/ui/components/avatar';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Button } from '@openpost/ui/components/button';
	import CopyButton from '#lib/components/copy-button.svelte';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { client } from '#lib/api/client.ts';
	import {
		adminQueryKeys,
		developerQueryKeys,
		openPostWorkspaceKey,
		OpenPostQueryError,
		publicProfileQueryKeys,
		workspaceAccessAuditQueryOptions,
		organizationQueryKeys,
		workspaceSettingsQueryKeys,
		workspaceTeamQueryOptions
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import {
		removeWorkspaceQueriesAfterAccessLoss,
		workspaceSettingsQueryAPI
	} from '#lib/query/workspace-settings.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { runScopedMutation, throwIfProblem } from '#lib/query/run-mutation.ts';
	import { showToast } from '#lib/toast.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';
	import type {
		TeamMember,
		WorkspaceAccessAuditEvent,
		WorkspaceInvitation,
		WorkspaceTeam
	} from '#lib/settings/settings-data.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatRecordDate } from '#lib/relative-time.ts';

	type WorkspaceRole = 'admin' | 'editor' | 'approver' | 'viewer';
	type InvitationStatus = WorkspaceInvitation['status'];
	type TeamStatus = 'all' | 'active' | 'inactive' | 'pending' | InvitationStatus;
	type DestructiveActionTarget =
		| { kind: 'revoke'; invitation: WorkspaceInvitation }
		| { kind: 'deactivate'; member: TeamMember }
		| { kind: 'remove'; member: TeamMember };
	type DestructiveAction = DestructiveActionTarget & { workspaceID: string };

	interface Props {
		workspaceID: string;
		organizationID: string;
		currentUserID: string;
		active?: boolean;
		onMembershipChanged?: () => void | Promise<void>;
	}

	let {
		workspaceID,
		organizationID,
		currentUserID,
		active = false,
		onMembershipChanged = () => undefined
	}: Props = $props();

	const unsavedChanges = getOptionalUnsavedChanges();
	let loading = $state(false);
	let loadError = $state('');
	let actionError = $state('');
	let team = $state.raw<WorkspaceTeam | null>(null);
	let auditEvents = $state.raw<WorkspaceAccessAuditEvent[]>([]);
	let auditReady = $state(false);
	let auditLoading = $state(false);
	let auditError = $state('');
	let inviteEmail = $state('');
	let inviteEmailTouched = $state(false);
	let inviteRole = $state<WorkspaceRole>('editor');
	let search = $state('');
	let roleFilter = $state<'all' | WorkspaceRole>('all');
	let statusFilter = $state<TeamStatus>('all');
	let busyKey = $state('');
	let createdInviteURL = $state('');
	let createdInviteDeliveryStatus = $state<WorkspaceInvitation['email_delivery_status'] | ''>('');
	let destructiveOpen = $state(false);
	let destructiveAction = $state.raw<DestructiveAction | null>(null);
	let requestSequence = 0;
	let loadedWorkspaceID = '';
	let mutationSequence = 0;
	let mutationScope = '';

	const canManage = $derived(team?.can_manage ?? false);
	const reportInitialLoad = registerSettingsInitialLoad(SETTINGS_INITIAL_LOAD_PARTICIPANT.members);
	$effect(() => {
		// Load-state reads stay unconditional so the effect keeps tracking them even
		// when an earlier term short-circuits; otherwise the boundary never settles.
		const scopeStale = loadedWorkspaceID !== workspaceID && !loadError;
		const waitingForTeam = loading && !team;
		const waitingForAudit = Boolean(team?.can_manage) && !auditReady && !auditError;
		reportInitialLoad(
			Boolean(active && workspaceID && (scopeStale || waitingForTeam || waitingForAudit))
		);
	});
	const inviteEmailError = $derived(
		!inviteEmail.trim()
			? m.settings_invite_email_required()
			: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail.trim())
				? ''
				: m.settings_invite_email_invalid()
	);
	const activeAdminCount = $derived(
		team?.members.filter((member) => member.role === 'admin' && member.status === 'active')
			.length ?? 0
	);
	function isLastActiveAdmin(member: TeamMember) {
		return member.role === 'admin' && member.status === 'active' && activeAdminCount <= 1;
	}
	function initials(value: string) {
		const parts = value
			.replace(/@.*/, '')
			.split(/[\s._-]+/)
			.filter(Boolean);
		return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
	}
	const draftDirty = $derived(Boolean(inviteEmail.trim()) || inviteRole !== 'editor');
	const normalizedSearch = $derived(search.trim().toLocaleLowerCase());
	const filterCount = $derived(Number(roleFilter !== 'all') + Number(statusFilter !== 'all'));
	const filtering = $derived(Boolean(normalizedSearch) || filterCount > 0);
	const showTeamFilters = $derived(
		(team?.members.length ?? 0) + (team?.invitations.length ?? 0) > 6 || filtering
	);
	function clearFilters() {
		search = '';
		roleFilter = 'all';
		statusFilter = 'all';
	}
	const filteredMembers = $derived.by(() => {
		if (
			!team ||
			(statusFilter !== 'all' && statusFilter !== 'active' && statusFilter !== 'inactive')
		)
			return [];
		return team.members.filter((member) => {
			if (roleFilter !== 'all' && member.role !== roleFilter) return false;
			if (
				(statusFilter === 'active' || statusFilter === 'inactive') &&
				member.status !== statusFilter
			)
				return false;
			return (
				!normalizedSearch ||
				member.email.toLocaleLowerCase().includes(normalizedSearch) ||
				(member.display_name ?? '').toLocaleLowerCase().includes(normalizedSearch)
			);
		});
	});
	const filteredInvitations = $derived.by(() => {
		if (!team || statusFilter === 'active' || statusFilter === 'inactive') return [];
		return team.invitations.filter((invitation) => {
			if (roleFilter !== 'all' && invitation.role !== roleFilter) return false;
			if (statusFilter === 'pending' && !invitationCanRecover(invitation.status)) return false;
			if (
				statusFilter !== 'all' &&
				statusFilter !== 'pending' &&
				invitation.status !== statusFilter
			)
				return false;
			return !normalizedSearch || invitation.email.toLocaleLowerCase().includes(normalizedSearch);
		});
	});
	const hasResults = $derived(filteredMembers.length > 0 || filteredInvitations.length > 0);
	const roleOptions = $derived([
		{ value: 'all', label: m.settings_team_all_roles() },
		{ value: 'admin', label: roleLabel('admin') },
		{ value: 'editor', label: roleLabel('editor') },
		{ value: 'approver', label: roleLabel('approver') },
		{ value: 'viewer', label: roleLabel('viewer') }
	]);
	const editableRoleOptions = $derived(
		roleOptions.slice(1).map((option) => ({ ...option, hint: roleDescription(option.value) }))
	);
	const invitationStatusOptions = $derived([
		{ value: 'created', label: m.settings_invitation_status_created() },
		{ value: 'queued', label: m.common_queued() },
		{ value: 'sent', label: m.settings_invitation_status_sent() },
		{ value: 'delivered', label: m.settings_invitation_status_delivered() },
		{
			value: 'delivery_failed',
			label: m.settings_invitation_status_delivery_failed()
		},
		{
			value: 'delivery_unavailable',
			label: m.settings_invitation_status_delivery_unavailable()
		},
		{ value: 'expired', label: m.settings_invitation_status_expired() },
		{ value: 'revoked', label: m.settings_invitation_status_revoked() },
		{ value: 'accepted', label: m.settings_invitation_status_accepted() }
	] satisfies Array<{ value: InvitationStatus; label: string }>);
	const statusOptions = $derived([
		{ value: 'all', label: m.settings_team_all_statuses() },
		{ value: 'active', label: m.workflows_active() },
		{ value: 'inactive', label: m.settings_member_status_inactive() },
		{ value: 'pending', label: m.common_pending() },
		...invitationStatusOptions
	]);

	$effect(() => {
		unsavedChanges?.set('member-settings', draftDirty, m.settings_unsaved_changes());
		return () => unsavedChanges?.clear('member-settings');
	});

	$effect(() => {
		const nextWorkspaceID = workspaceID;
		const nextMutationScope = `${nextWorkspaceID}:${currentUserID}`;
		if (nextMutationScope !== mutationScope) {
			mutationScope = nextMutationScope;
			mutationSequence += 1;
			busyKey = '';
		}
		if (!active || !nextWorkspaceID || loadedWorkspaceID === nextWorkspaceID) return;
		destructiveOpen = false;
		destructiveAction = null;
		void loadTeam({ targetWorkspaceID: nextWorkspaceID });
	});

	function presentTeam(data: {
		members?: TeamMember[] | null;
		invitations?: WorkspaceInvitation[] | null;
		current_seats: number;
		can_manage: boolean;
	}): WorkspaceTeam {
		return {
			members: data.members ?? [],
			invitations: data.invitations ?? [],
			current_seats: data.current_seats,
			can_manage: data.can_manage
		};
	}

	function clearTeamAfterAuthorizationLoss(targetWorkspaceID: string) {
		queryClient.removeQueries({
			predicate: (query) =>
				query.queryKey[0] === 'openpost' &&
				query.queryKey[1] === 'v1' &&
				query.queryKey[2] === 'workspace' &&
				query.queryKey[3] === targetWorkspaceID &&
				(query.queryKey[4] === 'team' || query.queryKey[4] === 'access-audit')
		});
		team = null;
		auditEvents = [];
		auditReady = false;
		auditError = '';
		createdInviteURL = '';
		createdInviteDeliveryStatus = '';
	}

	function clearWorkspaceAfterMembershipLoss(targetWorkspaceID: string) {
		removeWorkspaceQueriesAfterAccessLoss(queryClient, targetWorkspaceID);
		clearTeamAfterAuthorizationLoss(targetWorkspaceID);
	}

	async function reconcileSelfMembershipChange(
		targetWorkspaceID: string,
		actorID: string,
		accessLost: boolean
	) {
		if (!actorID || get(auth).user?.id !== actorID) return;
		if (accessLost) clearWorkspaceAfterMembershipLoss(targetWorkspaceID);
		const projection = auth.captureUserProjection(actorID);
		if (!projection) return;
		try {
			const bootstrap = await workspaceCtx.loadWorkspaces();
			if (get(auth).user?.id === actorID) auth.projectBootstrap(bootstrap, projection);
		} catch {
			// Mutation invalidations remain stale and retry when the next owner mounts.
		}
	}

	async function loadTeam(
		loadOptions: { targetWorkspaceID?: string; preserveCurrent?: boolean } = {}
	) {
		const targetWorkspaceID = loadOptions.targetWorkspaceID ?? workspaceID;
		if (!targetWorkspaceID) return;
		const sequence = ++requestSequence;
		const workspaceChanged = loadedWorkspaceID !== targetWorkspaceID;
		loadedWorkspaceID = targetWorkspaceID;
		loadError = '';
		actionError = '';
		if (workspaceChanged) {
			team = null;
			auditEvents = [];
			auditReady = false;
			auditError = '';
			createdInviteURL = '';
			createdInviteDeliveryStatus = '';
		}
		const options = workspaceTeamQueryOptions(workspaceSettingsQueryAPI, targetWorkspaceID);
		const cachedTeam = queryClient.getQueryData<Parameters<typeof presentTeam>[0]>(
			options.queryKey
		);
		if (cachedTeam !== undefined) team = presentTeam(cachedTeam);
		else if (!loadOptions.preserveCurrent) {
			team = null;
		}
		loading = !team;
		if (team?.can_manage) void loadAudit(targetWorkspaceID, sequence);
		try {
			const data = await queryClient.fetchQuery(options);
			if (sequence !== requestSequence || workspaceID !== targetWorkspaceID) return;
			const nextTeam = presentTeam(data);
			team = nextTeam;
			if (nextTeam.can_manage) void loadAudit(targetWorkspaceID, sequence);
			else {
				auditEvents = [];
				auditReady = false;
				auditError = '';
			}
		} catch (error) {
			if (sequence !== requestSequence || workspaceID !== targetWorkspaceID) return;
			if (error instanceof OpenPostQueryError && (error.status === 401 || error.status === 403)) {
				clearTeamAfterAuthorizationLoss(targetWorkspaceID);
			}
			loadError = toUserMessage(error, m.settings_team_load_failed());
		} finally {
			if (sequence === requestSequence) loading = false;
		}
	}

	async function loadAudit(targetWorkspaceID: string, sequence = requestSequence) {
		const options = workspaceAccessAuditQueryOptions(
			workspaceSettingsQueryAPI,
			targetWorkspaceID,
			20
		);
		const cachedAudit = queryClient.getQueryData<WorkspaceAccessAuditEvent[]>(options.queryKey);
		if (cachedAudit !== undefined) {
			auditEvents = cachedAudit;
			auditReady = true;
		} else {
			auditEvents = [];
			auditReady = false;
		}
		auditLoading = cachedAudit === undefined;
		auditError = '';
		try {
			const data = await queryClient.fetchQuery(options);
			if (sequence === requestSequence && workspaceID === targetWorkspaceID) {
				auditEvents = data ?? [];
				auditReady = true;
			}
		} catch (error) {
			if (sequence === requestSequence && workspaceID === targetWorkspaceID) {
				if (error instanceof OpenPostQueryError && (error.status === 401 || error.status === 403)) {
					clearTeamAfterAuthorizationLoss(targetWorkspaceID);
				}
				auditError = toUserMessage(error, m.settings_access_history_load_failed());
			}
		} finally {
			if (sequence === requestSequence) auditLoading = false;
		}
	}

	// Every team mutation shares the actor guard, one busy key and one error
	// slot. A newer mutation or a workspace switch makes older results stale.
	function runTeamMutation<T>(
		key: string,
		context: string,
		targetWorkspaceID: string,
		run: (isCurrent: () => boolean) => Promise<T>
	) {
		const sequence = ++mutationSequence;
		const isCurrent = () => sequence === mutationSequence && workspaceID === targetWorkspaceID;
		return runScopedMutation({
			context,
			isCurrent,
			setBusy: (busy) => (busyKey = busy ? key : ''),
			setError: (message) => (actionError = message),
			run: () => run(isCurrent)
		});
	}

	async function createInvitation(event: SubmitEvent) {
		event.preventDefault();
		inviteEmailTouched = true;
		if (!canManage || busyKey) return;
		if (inviteEmailError) {
			document.getElementById('team-invite-email')?.focus();
			return;
		}
		const targetWorkspaceID = workspaceID;
		const targetOrganizationID = organizationID;
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return;
		createdInviteURL = '';
		createdInviteDeliveryStatus = '';
		await runTeamMutation(
			'invite',
			m.settings_invite_failed(),
			targetWorkspaceID,
			async (isCurrent) => {
				const result = await client.POST('/workspaces/{id}/invitations', {
					params: { path: { id: targetWorkspaceID } },
					body: { email: inviteEmail.trim(), role: inviteRole }
				});
				throwIfProblem(result, m.settings_invite_failed());
				if (!result.data) throw new Error(m.settings_invite_failed());
				await reloadAfterMutation(targetWorkspaceID, targetOrganizationID, actorID, isCurrent);
				if (!isCurrent()) return;
				inviteEmail = '';
				inviteRole = 'editor';
				inviteEmailTouched = false;
				createdInviteURL = result.data.accept_url || '';
				createdInviteDeliveryStatus = result.data.email_delivery_status;
				showToast(m.settings_invite_created(), 'success');
			}
		);
	}

	async function updateMember(
		member: TeamMember,
		update: { role?: WorkspaceRole; status?: 'active' | 'inactive' },
		targetWorkspaceID = workspaceID,
		targetOrganizationID = organizationID
	) {
		if (!targetWorkspaceID || targetWorkspaceID !== workspaceID) return false;
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return false;
		const selfMutation = member.user_id === actorID;
		const result = await runTeamMutation(
			`member:${member.user_id}`,
			m.settings_member_update_failed(),
			targetWorkspaceID,
			async (isCurrent) => {
				throwIfProblem(
					await client.PATCH('/workspaces/{id}/members/{user_id}', {
						params: { path: { id: targetWorkspaceID, user_id: member.user_id } },
						body: update
					}),
					m.settings_member_update_failed()
				);
				if (selfMutation && update.status === 'inactive') {
					await invalidateMutationQueries(targetWorkspaceID, targetOrganizationID, actorID);
					await reconcileSelfMembershipChange(targetWorkspaceID, actorID, true);
					if (!isCurrent()) return false;
					showToast(m.settings_member_deactivated(), 'success');
					await onMembershipChanged();
					return isCurrent();
				}
				await reloadAfterMutation(targetWorkspaceID, targetOrganizationID, actorID, isCurrent);
				if (selfMutation) await reconcileSelfMembershipChange(targetWorkspaceID, actorID, false);
				if (!isCurrent()) return false;
				if (update.role) showToast(m.settings_member_role_updated(), 'success');
				if (update.status === 'inactive') showToast(m.settings_member_deactivated(), 'success');
				if (update.status === 'active') showToast(m.settings_member_reactivated(), 'success');
				if (selfMutation) {
					await onMembershipChanged();
					return isCurrent();
				}
				return true;
			}
		);
		return result.ok && result.value;
	}

	async function removeMember(
		member: TeamMember,
		targetWorkspaceID = workspaceID,
		targetOrganizationID = organizationID
	) {
		if (!targetWorkspaceID || targetWorkspaceID !== workspaceID) return false;
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return false;
		const selfMutation = member.user_id === actorID;
		const result = await runTeamMutation(
			`member:${member.user_id}`,
			m.settings_member_remove_failed(),
			targetWorkspaceID,
			async (isCurrent) => {
				throwIfProblem(
					await client.DELETE('/workspaces/{id}/members/{user_id}', {
						params: { path: { id: targetWorkspaceID, user_id: member.user_id } }
					}),
					m.settings_member_remove_failed()
				);
				if (selfMutation) {
					await invalidateMutationQueries(targetWorkspaceID, targetOrganizationID, actorID);
					await reconcileSelfMembershipChange(targetWorkspaceID, actorID, true);
					if (!isCurrent()) return false;
					showToast(m.settings_member_removed(), 'success');
					await onMembershipChanged();
					return isCurrent();
				}
				await reloadAfterMutation(targetWorkspaceID, targetOrganizationID, actorID, isCurrent);
				if (!isCurrent()) return false;
				showToast(m.settings_member_removed(), 'success');
				return true;
			}
		);
		return result.ok && result.value;
	}

	async function resendInvitation(invitation: WorkspaceInvitation) {
		const targetWorkspaceID = workspaceID;
		const targetOrganizationID = organizationID;
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return;
		createdInviteURL = '';
		createdInviteDeliveryStatus = '';
		await runTeamMutation(
			`invitation:${invitation.id}`,
			m.settings_invite_failed(),
			targetWorkspaceID,
			async (isCurrent) => {
				const result = await client.POST('/workspaces/{id}/invitations/{invitation_id}/resend', {
					params: { path: { id: targetWorkspaceID, invitation_id: invitation.id } }
				});
				throwIfProblem(result, m.settings_invite_failed());
				if (!result.data) throw new Error(m.settings_invite_failed());
				await reloadAfterMutation(targetWorkspaceID, targetOrganizationID, actorID, isCurrent);
				if (!isCurrent()) return;
				createdInviteURL = result.data.accept_url || '';
				createdInviteDeliveryStatus = result.data.email_delivery_status;
				showToast(m.settings_invitation_resent(), 'success');
			}
		);
	}

	async function revokeInvitation(
		invitation: WorkspaceInvitation,
		targetWorkspaceID = workspaceID,
		targetOrganizationID = organizationID
	) {
		if (!targetWorkspaceID || targetWorkspaceID !== workspaceID) return false;
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return false;
		const result = await runTeamMutation(
			`invitation:${invitation.id}`,
			m.settings_invitation_revoke_failed(),
			targetWorkspaceID,
			async (isCurrent) => {
				throwIfProblem(
					await client.DELETE('/workspaces/{id}/invitations/{invitation_id}', {
						params: { path: { id: targetWorkspaceID, invitation_id: invitation.id } }
					}),
					m.settings_invitation_revoke_failed()
				);
				await reloadAfterMutation(targetWorkspaceID, targetOrganizationID, actorID, isCurrent);
				if (!isCurrent()) return false;
				showToast(m.settings_invitation_revoked(), 'success');
				return true;
			}
		);
		return result.ok && result.value;
	}

	async function invalidateMutationQueries(
		targetWorkspaceID: string,
		targetOrganizationID: string,
		actorID: string
	) {
		if (!actorID || get(auth).user?.id !== actorID) return;
		queryClient.removeQueries({ queryKey: publicProfileQueryKeys.all() });
		const invalidations = [
			queryClient.invalidateQueries({ queryKey: adminQueryKeys.usersRoot() }),
			queryClient.invalidateQueries({
				queryKey: developerQueryKeys.mcpActivityRoot()
			}),
			queryClient.invalidateQueries({
				queryKey: workspaceSettingsQueryKeys.team(targetWorkspaceID)
			}),
			queryClient.invalidateQueries({
				queryKey: openPostWorkspaceKey(targetWorkspaceID, 'access-audit')
			}),
			queryClient.invalidateQueries({
				queryKey: workspaceSettingsQueryKeys.setup(targetWorkspaceID),
				exact: true
			})
		];
		if (targetOrganizationID) {
			invalidations.push(
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.auditRoot(targetOrganizationID)
				})
			);
		}
		invalidations.push(
			queryClient.invalidateQueries({
				queryKey: organizationQueryKeys.instanceAuditRoot()
			})
		);
		await Promise.all(invalidations);
	}

	async function reloadAfterMutation(
		targetWorkspaceID: string,
		targetOrganizationID: string,
		actorID: string,
		isCurrent: () => boolean
	) {
		await invalidateMutationQueries(targetWorkspaceID, targetOrganizationID, actorID);
		if (get(auth).user?.id !== actorID || !isCurrent()) return;
		loadedWorkspaceID = '';
		await loadTeam({ targetWorkspaceID, preserveCurrent: true });
	}

	onDestroy(() => {
		requestSequence += 1;
		mutationSequence += 1;
	});

	function requestDestructiveAction(action: DestructiveActionTarget) {
		destructiveAction = { ...action, workspaceID };
		destructiveOpen = true;
	}

	async function confirmDestructiveAction(): Promise<DestructiveActionOutcome> {
		const action = destructiveAction;
		if (!action) return { ok: false };
		if (action.kind === 'revoke') {
			const ok = await revokeInvitation(action.invitation, action.workspaceID);
			const message = ok ? undefined : actionError;
			if (!ok) actionError = '';
			return { ok, message };
		}
		if (action.kind === 'deactivate') {
			const ok = await updateMember(action.member, { status: 'inactive' }, action.workspaceID);
			const message = ok ? undefined : actionError;
			if (!ok) actionError = '';
			return { ok, message };
		}
		const ok = await removeMember(action.member, action.workspaceID);
		const message = ok ? undefined : actionError;
		if (!ok) actionError = '';
		return { ok, message };
	}

	function destructiveTitle() {
		if (destructiveAction?.kind === 'revoke') return m.settings_revoke_invitation_title();
		if (destructiveAction?.kind === 'deactivate') return m.settings_member_deactivate_title();
		return m.settings_member_remove_title();
	}

	function destructiveBody() {
		if (destructiveAction?.kind === 'revoke') return m.settings_revoke_invitation_body();
		if (destructiveAction?.kind === 'deactivate') {
			return destructiveAction.member.user_id === currentUserID
				? m.settings_member_deactivate_self_body()
				: m.settings_member_deactivate_body({ email: destructiveAction.member.email });
		}
		if (destructiveAction?.kind === 'remove') {
			return destructiveAction.member.user_id === currentUserID
				? m.settings_member_remove_self_body()
				: m.settings_member_remove_body({ email: destructiveAction.member.email });
		}
		return '';
	}

	function roleLabel(role: string) {
		if (role === 'admin') return m.settings_role_admin();
		if (role === 'approver') return m.settings_role_approver();
		if (role === 'viewer') return m.settings_role_viewer();
		return m.settings_role_editor();
	}

	function roleDescription(role: string) {
		if (role === 'admin') return m.settings_role_admin_description();
		if (role === 'approver')
			return workspaceCtx.savedSettings.approver_review_only
				? m.settings_approver_review_only_description()
				: m.settings_role_approver_description();
		if (role === 'viewer') return m.settings_role_viewer_description();
		return m.settings_role_editor_description();
	}

	function invitationDelivery(status: WorkspaceInvitation['email_delivery_status']) {
		switch (status) {
			case 'created':
				return {
					label: m.settings_invitation_delivery_created(),
					createdMessage: m.settings_invite_delivery_queued(),
					tone: 'success' as const,
					needsAction: false
				};
			case 'queued':
				return {
					label: m.settings_invitation_delivery_queued(),
					createdMessage: m.settings_invite_delivery_queued(),
					tone: 'success' as const,
					needsAction: false
				};
			case 'sent':
				return {
					label: m.settings_invitation_delivery_sent(),
					createdMessage: m.settings_invite_delivery_sent(),
					tone: 'success' as const,
					needsAction: false
				};
			case 'delivered':
				return {
					label: m.settings_invitation_delivery_delivered(),
					createdMessage: m.settings_invite_delivery_sent(),
					tone: 'success' as const,
					needsAction: false
				};
			case 'failed':
				return {
					label: m.settings_invitation_delivery_failed(),
					createdMessage: m.settings_invite_delivery_failed(),
					tone: 'warning' as const,
					needsAction: true
				};
			default:
				return {
					label: m.settings_invitation_delivery_unavailable(),
					createdMessage: m.settings_invite_delivery_unavailable(),
					tone: 'warning' as const,
					needsAction: true
				};
		}
	}

	function invitationStatusLabel(status: InvitationStatus) {
		return (
			invitationStatusOptions.find((option) => option.value === status)?.label ?? m.common_pending()
		);
	}

	function invitationCanRecover(status: InvitationStatus) {
		return status !== 'accepted' && status !== 'revoked';
	}

	function auditDescription(event: WorkspaceAccessAuditEvent) {
		const email = event.subject_email || m.settings_team_member_unknown();
		if (event.action === 'invitation.created')
			return m.settings_access_invitation_created({ email });
		if (event.action === 'invitation.resent') return m.settings_access_invitation_resent({ email });
		if (event.action === 'invitation.revoked')
			return m.settings_access_invitation_revoked({ email });
		if (event.action === 'invitation.accepted')
			return m.settings_access_invitation_accepted({ email });
		if (event.action === 'member.role_changed') {
			return m.settings_access_role_changed({
				email,
				from: roleLabel(event.previous_role || ''),
				to: roleLabel(event.role || '')
			});
		}
		if (event.action === 'member.deactivated')
			return m.settings_access_member_deactivated({ email });
		if (event.action === 'member.reactivated')
			return m.settings_access_member_reactivated({ email });
		if (event.action === 'member.removed') return m.settings_access_member_removed({ email });
		return event.action;
	}
</script>

{#snippet memberIdentity(member: TeamMember)}
	<Avatar.Root class="size-9 shrink-0">
		{#if member.avatar_url}<Avatar.Image src={member.avatar_url} alt="" />{/if}
		<Avatar.Fallback class="bg-muted text-xs font-medium text-muted-foreground">
			{initials(member.display_name || member.email)}
		</Avatar.Fallback>
	</Avatar.Root>
	<div class="min-w-0 flex-1">
		<p class="flex min-w-0 items-center gap-1.5 text-sm font-medium">
			<span class="wrap-anywhere">{member.display_name || member.email}</span>
			{#if member.user_id === currentUserID}<span class="shrink-0 font-normal text-muted-foreground"
					>{m.settings_member_you()}</span
				>{/if}
		</p>
		{#if member.display_name}
			<p class="text-xs wrap-anywhere text-muted-foreground">{member.email}</p>
		{/if}
	</div>
{/snippet}

{#if loadError}
	<div data-testid="team-load-error" class="mb-4">
		<InlineNotice tone={team ? 'warning' : 'error'} message={loadError}>
			{#snippet actions()}
				<Button
					variant="outline"
					size="sm"
					onclick={() =>
						void loadTeam({
							targetWorkspaceID: workspaceID,
							preserveCurrent: Boolean(createdInviteURL)
						})}
					disabled={loading}
				>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	</div>
{/if}
{#if actionError}
	<div data-testid="team-error" class="mb-4">
		<InlineNotice tone="error" message={actionError} />
	</div>
{/if}

{#if loading && !team}
	<PageLoading layout="list" label={m.common_loading()} items={3} />
{:else if team}
	{#if canManage}
		<div class="@container">
			<form
				novalidate
				onsubmit={createInvitation}
				class="mb-6 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 @lg:grid-cols-[minmax(0,1fr)_9rem_auto]"
			>
				<FormField
					id="team-invite-email"
					class="col-span-full min-w-0 @lg:col-span-1"
					label={m.settings_invite_email()}
					error={inviteEmailError}
					touched={inviteEmailTouched}
				>
					{#snippet children({ id, describedBy, invalid })}
						<Input
							{id}
							aria-describedby={describedBy}
							aria-invalid={invalid}
							data-testid="team-invite-email"
							type="email"
							required
							disabled={busyKey === 'invite'}
							bind:value={inviteEmail}
							onblur={() => (inviteEmailTouched = Boolean(inviteEmail.trim()))}
							placeholder="teammate@example.com"
							autocomplete="email"
						/>
					{/snippet}
				</FormField>
				<FormField class="min-w-0" id="team-invite-role" label={m.settings_role()}>
					{#snippet children({ id, invalid })}
						<AppSelect
							{id}
							ariaInvalid={invalid}
							bind:value={inviteRole}
							disabled={busyKey === 'invite'}
							ariaDescribedBy="invite-role-help"
							options={editableRoleOptions}
							ariaLabel={m.settings_role()}
						/>
					{/snippet}
				</FormField>
				<div class="pt-[21px]">
					<Button
						type="submit"
						class="[@media(pointer:coarse)]:min-h-11"
						disabled={Boolean(busyKey)}
					>
						{#if busyKey === 'invite'}
							<ProtectedIcon
								icon="loading"
								class="size-4 animate-spin motion-reduce:animate-none"
							/>
						{:else}
							<ThemeIcon role="send" class="size-4" />
						{/if}
						{m.settings_send_invite()}
					</Button>
				</div>
				<p
					id="invite-role-help"
					aria-live="polite"
					class="col-span-full text-xs leading-5 text-muted-foreground"
				>
					<span class="font-medium text-foreground">{roleLabel(inviteRole)}</span>
					<span aria-hidden="true"> · </span>
					{roleDescription(inviteRole)}
				</p>
			</form>
		</div>
	{:else}
		<p class="mb-6 text-sm text-muted-foreground">{m.settings_team_read_only()}</p>
	{/if}

	{#if createdInviteURL}
		<div data-testid="team-invite-link" data-feedback-redact>
			<InlineNotice
				tone={invitationDelivery(createdInviteDeliveryStatus || 'unavailable').tone}
				class="mb-6"
			>
				<p class="font-medium">
					{invitationDelivery(createdInviteDeliveryStatus || 'unavailable').createdMessage}
				</p>
				<div class="mt-2 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
					<p class="min-w-0 flex-1 rounded-md bg-background px-3 py-2 font-mono text-xs break-all">
						{createdInviteURL}
					</p>
					<CopyButton
						variant="outline"
						size="sm"
						label={m.common_copy_link()}
						value={createdInviteURL}
						scopeKey={`${currentUserID}:${workspaceID}`}
						errorMessage={m.interaction_copy_failed()}
					/>
				</div>
			</InlineNotice>
		</div>
	{/if}

	{#if showTeamFilters}
		<div class="@container mb-4 flex items-center gap-2">
			<div class="relative min-w-0 flex-1">
				<ThemeIcon
					role="search"
					class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					id="team-search"
					data-testid="team-search"
					bind:value={search}
					class="ps-9"
					aria-label={m.settings_team_search()}
					placeholder={m.settings_instance_search_users()}
				/>
			</div>
			<Popover.Root>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button {...props} variant="outline" aria-label={m.common_filters()} class="shrink-0">
							<ThemeIcon role="filter" class="size-4" />
							<span class="hidden @sm:inline">{m.common_filters()}</span>
							{#if filterCount}<span class="rounded-full bg-muted px-1.5 text-xs"
									>{filterCount}</span
								>{/if}
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="end" class="w-64 space-y-3">
					<FormField id="team-role-filter" label={m.settings_team_filter_role()}>
						{#snippet children({ id })}
							<AppSelect
								{id}
								bind:value={roleFilter}
								options={roleOptions}
								ariaLabel={m.settings_team_filter_role()}
							/>
						{/snippet}
					</FormField>
					<FormField id="team-status-filter" label={m.settings_team_filter_status()}>
						{#snippet children({ id })}
							<AppSelect
								{id}
								bind:value={statusFilter}
								options={statusOptions}
								ariaLabel={m.settings_team_filter_status()}
							/>
						{/snippet}
					</FormField>
				</Popover.Content>
			</Popover.Root>
			{#if filtering}
				<Button
					variant="ghost"
					size="icon"
					aria-label={m.common_clear_filters()}
					onclick={clearFilters}
				>
					<ThemeIcon role="close" class="size-4" />
				</Button>
			{/if}
		</div>
	{/if}

	{#if !hasResults}
		<p class="py-6 text-sm text-muted-foreground">{m.settings_team_no_results()}</p>
	{:else}
		<div class="@container space-y-8">
			{#if filteredMembers.length}
				<section aria-labelledby="team-members-heading" class="min-w-0">
					<div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
						<h2 id="team-members-heading" class="text-sm font-semibold">
							{m.settings_members()}
						</h2>
						<p class="text-xs text-muted-foreground">
							{team.current_seats === 1
								? m.settings_seat_reserved()
								: m.settings_seats_reserved({ count: team.current_seats })}
						</p>
					</div>
					<ul data-testid="team-members-list" class="divide-y border-y">
						{#each filteredMembers as member (member.user_id)}
							{@const lastAdmin = isLastActiveAdmin(member)}
							<li class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-3">
								<div class="flex min-w-0 flex-1 items-center gap-3">
									{@render memberIdentity(member)}
								</div>
								<div
									class={[
										'ms-auto flex min-w-0 flex-wrap items-center gap-2',
										canManage && 'w-full ps-12 @md:w-auto @md:ps-0'
									]}
								>
									{#if member.status !== 'active'}
										<span class="rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
											>{m.settings_member_status_inactive()}</span
										>
									{/if}
									{#if canManage && lastAdmin}
										<span
											class="inline-flex items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs font-medium"
										>
											<ThemeIcon role="lock" class="size-3.5" />{roleLabel(member.role)}
										</span>
										<p class="min-w-0 flex-1 text-xs text-muted-foreground @md:hidden">
											{m.settings_member_last_admin()}
										</p>
									{:else if canManage}
										<AppSelect
											value={member.role}
											options={editableRoleOptions}
											ariaLabel={m.settings_member_role_for({ email: member.email })}
											disabled={Boolean(busyKey)}
											class="min-w-0 flex-1 @md:w-32 @md:flex-none"
											onValueChange={(role) => {
												if (
													role === 'admin' ||
													role === 'editor' ||
													role === 'approver' ||
													role === 'viewer'
												) {
													void updateMember(member, { role });
												}
											}}
										/>
										<DropdownMenu.Root>
											<DropdownMenu.Trigger>
												{#snippet child({ props })}
													<Button
														{...props}
														variant="ghost"
														size="icon"
														disabled={Boolean(busyKey)}
														aria-label={m.common_actions_for({
															name: member.display_name || member.email
														})}
													>
														{#if busyKey === `member:${member.user_id}`}
															<ProtectedIcon
																icon="loading"
																class="size-4 animate-spin motion-reduce:animate-none"
															/>
														{:else}
															<ThemeIcon role="more-horizontal" class="size-4" />
														{/if}
													</Button>
												{/snippet}
											</DropdownMenu.Trigger>
											<DropdownMenu.Content align="end" class="w-56">
												{#if member.status === 'active'}
													<DropdownMenu.Item
														onSelect={() =>
															requestDestructiveAction({ kind: 'deactivate', member })}
													>
														<ThemeIcon role="lock" class="size-4" />
														{m.settings_member_deactivate()}
													</DropdownMenu.Item>
												{:else}
													<DropdownMenu.Item
														onSelect={() => void updateMember(member, { status: 'active' })}
													>
														<ThemeIcon role="refresh" class="size-4" />
														{m.settings_member_reactivate()}
													</DropdownMenu.Item>
												{/if}
												<DropdownMenu.Separator />
												<DropdownMenu.Item
													variant="destructive"
													onSelect={() => requestDestructiveAction({ kind: 'remove', member })}
												>
													<ThemeIcon role="delete" class="size-4" />
													{m.common_remove()}
												</DropdownMenu.Item>
											</DropdownMenu.Content>
										</DropdownMenu.Root>
									{:else}
										<span class="text-sm text-muted-foreground">{roleLabel(member.role)}</span>
									{/if}
								</div>
								{#if canManage && lastAdmin}
									<p class="hidden w-full ps-12 text-xs text-muted-foreground @md:block">
										{m.settings_member_last_admin()}
									</p>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			{#if filteredInvitations.length || !filtering}
				<section aria-labelledby="team-invitations-heading" class="min-w-0">
					<h2 id="team-invitations-heading" class="mb-2 text-sm font-semibold">
						{m.settings_pending_invitations()}
					</h2>
					{#if filteredInvitations.length === 0}
						<p class="border-y py-4 text-sm text-muted-foreground">
							{m.settings_no_pending_invitations()}
						</p>
					{:else}
						<ul data-testid="team-invitations-list" class="divide-y border-y">
							{#each filteredInvitations as invitation (invitation.id)}
								{@const delivery = invitationDelivery(invitation.email_delivery_status)}
								{@const recoverable = invitationCanRecover(invitation.status)}
								{@const canResend = canManage && recoverable}
								<li class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-3">
									<div class="min-w-0 flex-1">
										<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
											<p class="text-sm font-medium wrap-anywhere">{invitation.email}</p>
											<span class="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
												>{invitationStatusLabel(invitation.status)}</span
											>
										</div>
										<div
											class="mt-1 flex flex-wrap items-baseline gap-x-3 text-xs text-muted-foreground"
										>
											<span>
												{#if recoverable && invitation.status !== 'expired'}
													{m.settings_invitation_details({
														role: roleLabel(invitation.role),
														date: formatRecordDate(invitation.expires_at)
													})}
												{:else}
													{roleLabel(invitation.role)}
													{#if invitation.status === 'expired'}
														· <time datetime={invitation.expires_at}
															>{formatRecordDate(invitation.expires_at)}</time
														>
													{/if}
												{/if}
											</span>
											<p
												data-testid={`invitation-email-delivery-${invitation.id}`}
												class={[
													'text-xs',
													delivery.needsAction ? 'text-warning-foreground' : 'text-muted-foreground'
												]}
											>
												{delivery.label}{#if delivery.needsAction && canResend}.
													{m.settings_invitation_delivery_action()}{/if}
											</p>
										</div>
									</div>
									{#if canResend}
										<div class="flex w-full flex-wrap items-center gap-2 @lg:w-auto">
											<Button
												variant="outline"
												size="sm"
												class="[@media(pointer:coarse)]:min-h-11"
												disabled={Boolean(busyKey)}
												onclick={() => void resendInvitation(invitation)}
											>
												{#if busyKey === `invitation:${invitation.id}`}
													<ProtectedIcon
														icon="loading"
														class="size-4 animate-spin motion-reduce:animate-none"
													/>
												{/if}
												{m.settings_invitation_resend()}
											</Button>
											<Button
												variant="ghost"
												size="sm"
												class="[@media(pointer:coarse)]:min-h-11"
												disabled={Boolean(busyKey)}
												onclick={() => requestDestructiveAction({ kind: 'revoke', invitation })}
											>
												{m.settings_cancel_invitation()}
											</Button>
										</div>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			{/if}
		</div>
	{/if}

	{#if canManage}
		<section class="mt-8 space-y-2" aria-labelledby="team-access-history-heading">
			<div>
				<h2 id="team-access-history-heading" class="text-sm font-semibold">
					{m.settings_access_history()}
				</h2>
			</div>
			{#if auditError}
				<InlineNotice tone={auditReady ? 'warning' : 'error'} message={auditError}>
					{#snippet actions()}
						<Button
							variant="outline"
							size="sm"
							onclick={() => void loadAudit(workspaceID)}
							disabled={auditLoading}
						>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
			{#if auditLoading && !auditReady}
				<PageLoading layout="list" label={m.common_loading()} items={3} />
			{:else if auditReady && auditEvents.length === 0}
				<p class="text-sm text-muted-foreground">{m.settings_access_history_empty()}</p>
			{:else if auditReady}
				<ol class="divide-y border-y">
					{#each auditEvents as event (event.id)}
						<li
							class="flex min-w-0 flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
						>
							<span class="min-w-0 break-words">{auditDescription(event)}</span><time
								class="shrink-0 text-xs text-muted-foreground"
								datetime={event.created_at}>{formatRecordDate(event.created_at)}</time
							>
						</li>
					{/each}
				</ol>
			{/if}
		</section>
	{/if}
{/if}

<DestructiveConfirmDialog
	bind:open={destructiveOpen}
	mark="stop"
	title={destructiveTitle()}
	description={destructiveBody()}
	confirmLabel={destructiveAction?.kind === 'deactivate'
		? m.settings_member_deactivate()
		: destructiveAction?.kind === 'remove'
			? m.common_remove()
			: m.settings_cancel_invitation()}
	onConfirm={confirmDestructiveAction}
/>
