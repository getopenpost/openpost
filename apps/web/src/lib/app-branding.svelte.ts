import { defaultAppBranding, type AppBrandingProfile } from '@openpost/query-catalog';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { auth } from '#lib/stores/auth.ts';
import { untrack } from 'svelte';
import { get } from 'svelte/store';

// Branding is intentionally memory-only and scoped to the current identity.
// A previous workspace's logo must never survive a switch, logout or public route.
const state = $state<{
	identity: string;
	active: boolean;
	profile: AppBrandingProfile;
	/** Unsaved branding, shown in place while its form is open. */
	draft: { identity: string; profile: AppBrandingProfile } | null;
}>({
	identity: '',
	active: false,
	profile: defaultAppBranding,
	draft: null
});
export const appBranding = {
	get profile() {
		const identity = `${get(auth).user?.id ?? ''}:${workspaceCtx.currentWorkspace?.id ?? ''}`;
		if (!state.active || state.identity !== identity) return defaultAppBranding;
		return state.draft?.identity === identity ? state.draft.profile : state.profile;
	},
	title(value: string) {
		// Read the name up front so every title tracks it, even one without the brand.
		const name = this.profile.display_name;
		return value.replaceAll('OpenPost', () => name);
	},
	apply(identity: string, active: boolean, profile: AppBrandingProfile) {
		state.identity = identity;
		state.active = active;
		state.profile = profile;
	},
	tryOn(profile: AppBrandingProfile | null) {
		state.draft = profile && { identity: untrack(() => state.identity), profile };
	}
};
