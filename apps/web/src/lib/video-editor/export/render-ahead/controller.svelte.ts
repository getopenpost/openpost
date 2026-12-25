/**
 * Lightweight background idle render-ahead and Export-dialog boost controller.
 *
 * Keeps the cold video editor route free of `mediabunny` and export compositor imports: the heavy
 * worker pass (`./pass`) loads lazily only after the editor is quiet for 2 s or when the Export
 * dialog opens.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { isAbortError } from '@openpost/editor-shared/abort';
import type { Project } from '../../project/types';
import { editorSettings } from '../../settings/editor-settings.svelte';
import {
	checkRenderAheadEnvironment,
	type BatteryLike,
	type RenderAheadEnvironmentProbe
} from './environment-guard';
import type {
	ActiveRenderAheadHandoff,
	ClaimedInFlightPieces,
	InFlightClaimRequest,
	RenderAheadProgressSnapshot
} from './handoff-types';
import type { RenderAheadPassOptions, RenderAheadPassResult, RenderAheadTarget } from './pass';
import {
	RENDER_AHEAD_MIN_BATTERY_LEVEL,
	RENDER_AHEAD_QUIET_MS,
	renderAheadScopeForWorkspace
} from './version';

export type { RenderAheadProgressSnapshot, RenderAheadTarget };

const LAST_EXPORT_SETTINGS_KEY = 'openpost:video-editor:last-export-settings-v1';
const HANDOFF_GRACE_MS = 5_000;

export interface ExportRenderAheadSession {
	/** Claim matching in-flight pieces from an active idle/dialog pass, or abort it if settings differ. */
	claimInFlight(wanted: InFlightClaimRequest): ClaimedInFlightPieces | null;
	/** Immediately abort any active pass that was not claimed by this export. */
	abortRemaining(): void;
	/** Release the export lock and re-arm idle checks once export finishes. */
	release(): void;
}

interface ActiveRunState {
	mode: 'idle' | 'dialog';
	controller: AbortController;
	projectId: string;
	scope: string;
	handoff: ActiveRenderAheadHandoff | null;
	claimed: boolean;
}

interface CompletedIdleSignature {
	contentVersion: number;
	projectId: string;
	workspaceId: string | undefined;
	mediaSig: string;
	rememberedSettingsRaw: string | null;
}

function mediaListSignature(media: readonly MediaMetadata[]): string {
	if (media.length === 0) return '';
	let out = `${media.length}`;
	for (let i = 0; i < media.length; i++) {
		const m = media[i]!;
		out += `|${m.id}:${m.fileSize ?? 0}:${m.fileLastModified ?? 0}:${m.contentHash ?? ''}`;
	}
	return out;
}

function readRememberedSettingsRaw(): string | null {
	try {
		return globalThis.localStorage?.getItem(LAST_EXPORT_SETTINGS_KEY) ?? null;
	} catch {
		return null;
	}
}

export interface AttachedEditorContext {
	project: () => Project | null;
	media: () => readonly MediaMetadata[];
	workspaceId: () => string | undefined;
	/** True while playback, scrubbing, loading, agent command, export, or heavy media tasks run. */
	isBusy: () => boolean;
}

export interface RenderAheadControllerDeps {
	quietMs?: number;
	envProbe?: RenderAheadEnvironmentProbe;
	isEnabled?: () => boolean;
	resolveTarget?: (
		project: Project,
		media: readonly MediaMetadata[],
		workspaceId: string | undefined,
		signal: AbortSignal
	) => Promise<RenderAheadTarget | null>;
	runPass?: (options: RenderAheadPassOptions) => Promise<RenderAheadPassResult>;
}

export class RenderAheadController {
	/** Reactive counter bumped whenever a piece lands in storage. */
	revision = $state(0);
	/** Live readiness snapshot pushed directly by the active pass (avoids dialog re-planning). */
	progress = $state.raw<RenderAheadProgressSnapshot | null>(null);

	private attached: AttachedEditorContext | null = null;
	private activeExports = 0;
	private lastActivityAt = 0;
	private contentVersion = 0;
	private lastCompletedIdle: CompletedIdleSignature | null = null;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private handoffGraceTimer: ReturnType<typeof setTimeout> | null = null;
	private handoffPending = false;
	private currentRun: ActiveRunState | null = null;
	private dialogToken = 0;
	private activeDialogToken: number | null = null;
	private batteryRef: BatteryLike | null = null;
	private batteryListener: (() => void) | null = null;
	private readonly quietMs: number;
	private readonly envProbe?: RenderAheadEnvironmentProbe;
	private readonly isEnabled: () => boolean;
	private readonly customResolveTarget?: RenderAheadControllerDeps['resolveTarget'];
	private readonly customRunPass?: RenderAheadControllerDeps['runPass'];

	constructor(deps: RenderAheadControllerDeps = {}) {
		this.quietMs = deps.quietMs ?? RENDER_AHEAD_QUIET_MS;
		this.envProbe = deps.envProbe;
		this.isEnabled = deps.isEnabled ?? (() => editorSettings.prepareExportsWhileEditing);
		this.customResolveTarget = deps.resolveTarget;
		this.customRunPass = deps.runPass;
	}

	/** Attach the open editor session so quiet idle periods trigger background render-ahead. */
	attach(context: AttachedEditorContext): () => void {
		this.detach();
		this.attached = context;
		this.lastActivityAt = Date.now();
		this.lastCompletedIdle = null;
		this.watchBattery();
		this.scheduleIdleCheck(this.quietMs);
		return () => {
			if (this.attached === context) this.detach();
		};
	}

	detach(): void {
		this.attached = null;
		this.activeDialogToken = null;
		this.lastCompletedIdle = null;
		this.progress = null;
		this.clearIdleTimer();
		this.clearHandoffGrace();
		this.stopCurrentRun();
		this.unwatchBattery();
	}

	/**
	 * Called on pointer, wheel, drag, scrub, or pause activity.
	 * Intentionally O(1) with zero reactive writes or timer churn during playback/dragging.
	 */
	noteActivity(): void {
		this.lastActivityAt = Date.now();
		if (this.currentRun?.mode === 'idle' && !this.currentRun.claimed) {
			this.stopCurrentRun();
		}
		if (
			this.idleTimer === null &&
			this.attached &&
			this.activeDialogToken === null &&
			this.activeExports === 0
		) {
			this.scheduleIdleCheck(this.quietMs);
		}
	}

	/** Called when timeline items, tracks, transitions, compositions, definitions, or media change. */
	noteContentChange(): void {
		this.contentVersion += 1;
		this.lastCompletedIdle = null;
		this.noteActivity();
	}

	/** Immediately preempt idle render-ahead when playback, scrubbing, or busy tasks start. */
	preemptIdle(): void {
		this.lastActivityAt = Date.now();
		if (
			this.currentRun?.mode === 'idle' &&
			!this.currentRun.claimed &&
			!this.handoffPending &&
			this.activeExports === 0
		) {
			this.stopCurrentRun();
		}
	}

	/**
	 * Preserve an in-flight dialog/idle pass across the brief gap between clicking Export (which
	 * closes the Export dialog) and `renderVideoExport` claiming those in-flight pieces.
	 */
	prepareHandoffToExport(): void {
		if (!this.currentRun) return;
		this.handoffPending = true;
		this.clearHandoffGrace();
		this.handoffGraceTimer = setTimeout(() => {
			this.handoffGraceTimer = null;
			if (!this.handoffPending) return;
			this.handoffPending = false;
			if (this.activeExports === 0 && this.activeDialogToken === null) {
				this.stopCurrentRun();
			}
		}, HANDOFF_GRACE_MS);
	}

	/**
	 * Coordinate an active video export with render-ahead. When a pass is already rendering pieces
	 * of the same project, keep its workers alive so Export can claim in-flight pieces instead of
	 * throwing work away; abort immediately if the project or settings do not match.
	 */
	beginExport(context?: { projectId?: string; workspaceId?: string }): ExportRenderAheadSession {
		this.activeExports += 1;
		this.handoffPending = false;
		this.clearHandoffGrace();
		this.clearIdleTimer();

		const scope = context ? renderAheadScopeForWorkspace(context.workspaceId) : undefined;
		const matchingRun =
			this.currentRun &&
			context?.projectId &&
			this.currentRun.projectId === context.projectId &&
			this.currentRun.scope === scope
				? this.currentRun
				: null;
		if (!matchingRun) {
			this.stopCurrentRun();
		}

		let released = false;
		let claimedRun: ActiveRunState | null = null;

		const abortRemaining = (): void => {
			if (claimedRun) return;
			if (matchingRun && this.currentRun === matchingRun) {
				this.stopCurrentRun();
			}
		};

		const claimInFlight = (wanted: InFlightClaimRequest): ClaimedInFlightPieces | null => {
			if (!matchingRun || this.currentRun !== matchingRun || !matchingRun.handoff) {
				abortRemaining();
				return null;
			}
			const claimed = matchingRun.handoff.claimInFlight(wanted);
			if (!claimed) {
				abortRemaining();
				return null;
			}
			matchingRun.claimed = true;
			claimedRun = matchingRun;
			return claimed;
		};

		const release = (): void => {
			if (released) return;
			released = true;
			if (matchingRun && this.currentRun === matchingRun) {
				this.stopCurrentRun();
			}
			this.activeExports = Math.max(0, this.activeExports - 1);
			if (this.activeExports === 0 && this.attached && this.activeDialogToken === null) {
				this.lastActivityAt = Date.now();
				this.scheduleIdleCheck(this.quietMs);
			}
		};

		return { claimInFlight, abortRemaining, release };
	}

	/** Immediately pause all render-ahead workers (for callers without piece-level handoff). */
	pauseForExport(): () => void {
		const session = this.beginExport();
		session.abortRemaining();
		return session.release;
	}

	/**
	 * Opening the Export dialog (or changing its shown settings) boosts remaining pieces at full
	 * power. Returns a release handle to call when settings change or the dialog closes.
	 */
	boostDialog(target: RenderAheadTarget): () => void {
		const token = ++this.dialogToken;
		this.activeDialogToken = token;
		this.handoffPending = false;
		this.clearHandoffGrace();
		this.clearIdleTimer();
		this.stopCurrentRun();
		this.progress = null;

		if (
			this.isEnabled() &&
			this.activeExports === 0 &&
			(this.customRunPass !== undefined || Boolean(globalThis.navigator?.storage?.getDirectory))
		) {
			const controller = new AbortController();
			const run: ActiveRunState = {
				mode: 'dialog',
				controller,
				projectId: target.project.id,
				scope: renderAheadScopeForWorkspace(target.workspaceId),
				handoff: null,
				claimed: false
			};
			this.currentRun = run;
			void this.executePass({
				target,
				mode: 'dialog',
				signal: controller.signal,
				onPieceSaved: () => {
					this.revision += 1;
				},
				onProgress: (snapshot) => {
					if (this.currentRun === run) {
						this.progress = snapshot;
					}
				},
				registerHandoff: (handoff) => {
					if (this.currentRun === run) {
						run.handoff = handoff;
					}
				},
				abortPass: () => {
					controller.abort();
				}
			})
				.catch((error) => {
					if (!isAbortError(error)) {
						// Background preparation is best-effort and never surfaces errors.
					}
				})
				.finally(() => {
					if (this.currentRun === run) {
						this.currentRun = null;
					}
				});
		}

		return () => {
			if (this.activeDialogToken !== token) return;
			this.activeDialogToken = null;
			this.progress = null;
			if (!this.handoffPending && !this.currentRun?.claimed) {
				this.stopCurrentRun();
			}
			if (this.attached && this.activeExports === 0 && !this.handoffPending) {
				this.lastActivityAt = Date.now();
				this.scheduleIdleCheck(this.quietMs);
			}
		};
	}

	/** Current active mode, exposed for tests. */
	get activeMode(): 'idle' | 'dialog' | null {
		return this.currentRun?.mode ?? null;
	}

	/** Notify that the user toggled "Prepare exports while I edit". */
	syncEnabledSetting(enabled: boolean): void {
		if (!enabled) {
			this.clearIdleTimer();
			this.clearHandoffGrace();
			this.handoffPending = false;
			this.stopCurrentRun();
			return;
		}
		if (this.attached && this.activeExports === 0 && this.activeDialogToken === null) {
			this.lastActivityAt = Date.now();
			this.scheduleIdleCheck(this.quietMs);
		}
	}

	private async executePass(options: RenderAheadPassOptions): Promise<RenderAheadPassResult> {
		if (this.customRunPass) return this.customRunPass(options);
		const { runRenderAheadPass } = await import('./pass');
		return runRenderAheadPass(options);
	}

	private async resolveIdleTarget(
		project: Project,
		media: readonly MediaMetadata[],
		workspaceId: string | undefined,
		signal: AbortSignal
	): Promise<RenderAheadTarget | null> {
		if (this.customResolveTarget) {
			return this.customResolveTarget(project, media, workspaceId, signal);
		}
		const { resolveDefaultRenderAheadTarget } = await import('./pass');
		return resolveDefaultRenderAheadTarget(project, media, workspaceId, signal);
	}

	private clearIdleTimer(): void {
		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	private clearHandoffGrace(): void {
		if (this.handoffGraceTimer !== null) {
			clearTimeout(this.handoffGraceTimer);
			this.handoffGraceTimer = null;
		}
	}

	private stopCurrentRun(): void {
		if (!this.currentRun) return;
		const run = this.currentRun;
		this.currentRun = null;
		run.handoff = null;
		run.controller.abort();
	}

	private scheduleIdleCheck(delayMs: number): void {
		this.clearIdleTimer();
		if (!this.attached) return;
		this.idleTimer = setTimeout(
			() => {
				this.idleTimer = null;
				void this.maybeStartIdle();
			},
			Math.max(20, delayMs)
		);
	}

	private async maybeStartIdle(): Promise<void> {
		const ctx = this.attached;
		if (!ctx || this.activeExports > 0 || this.activeDialogToken !== null || this.currentRun) {
			return;
		}
		if (!this.isEnabled()) return;

		const elapsed = Date.now() - this.lastActivityAt;
		if (elapsed < this.quietMs) {
			this.scheduleIdleCheck(this.quietMs - elapsed);
			return;
		}
		if (ctx.isBusy()) {
			this.scheduleIdleCheck(this.quietMs);
			return;
		}

		const project = ctx.project();
		if (!project) return;
		const media = ctx.media();
		const workspaceId = ctx.workspaceId();
		const mediaSig = mediaListSignature(media);
		const rememberedSettingsRaw = readRememberedSettingsRaw();
		const versionAtStart = this.contentVersion;

		// Skip planning completely when neither project content, media, nor export target changed
		// since the last completed idle pass (avoids main-thread work after hover/scroll/playback).
		const prev = this.lastCompletedIdle;
		if (
			prev &&
			prev.contentVersion === versionAtStart &&
			prev.projectId === project.id &&
			prev.workspaceId === workspaceId &&
			prev.mediaSig === mediaSig &&
			prev.rememberedSettingsRaw === rememberedSettingsRaw
		) {
			return;
		}

		const env = await checkRenderAheadEnvironment(this.envProbe);
		if (!env.allowed) return;
		if (
			this.attached !== ctx ||
			this.activeExports > 0 ||
			this.activeDialogToken !== null ||
			this.currentRun ||
			ctx.isBusy() ||
			Date.now() - this.lastActivityAt < this.quietMs
		) {
			this.scheduleIdleCheck(this.quietMs);
			return;
		}

		const controller = new AbortController();
		const run: ActiveRunState = {
			mode: 'idle',
			controller,
			projectId: project.id,
			scope: renderAheadScopeForWorkspace(workspaceId),
			handoff: null,
			claimed: false
		};
		this.currentRun = run;

		try {
			const target = await this.resolveIdleTarget(project, media, workspaceId, controller.signal);
			if (!target || controller.signal.aborted) return;
			if (ctx.isBusy()) {
				controller.abort();
				return;
			}
			await this.executePass({
				target,
				mode: 'idle',
				signal: controller.signal,
				onPieceSaved: () => {
					this.revision += 1;
				},
				registerHandoff: (handoff) => {
					if (this.currentRun === run) {
						run.handoff = handoff;
					}
				},
				abortPass: () => {
					controller.abort();
				}
			});
			if (!controller.signal.aborted && !run.claimed && this.contentVersion === versionAtStart) {
				this.lastCompletedIdle = {
					contentVersion: versionAtStart,
					projectId: project.id,
					workspaceId,
					mediaSig,
					rememberedSettingsRaw
				};
			}
		} catch (error) {
			if (!isAbortError(error)) {
				// Idle render-ahead never interrupts the editor on transient errors.
			}
		} finally {
			if (this.currentRun === run) {
				this.currentRun = null;
			}
		}
	}

	private watchBattery(): void {
		// SAFETY: Navigator.getBattery is an optional Chromium extension checked via optional chaining below.
		const nav = globalThis.navigator as
			| (Navigator & { getBattery?: () => Promise<BatteryLike> })
			| undefined;
		if (!nav?.getBattery) return;
		void nav
			.getBattery()
			.then((battery) => {
				if (!this.attached) return;
				this.batteryRef = battery;
				const onChange = () => {
					if (!battery.charging && battery.level < RENDER_AHEAD_MIN_BATTERY_LEVEL) {
						if (this.currentRun?.mode === 'idle') this.stopCurrentRun();
					} else if (
						this.attached &&
						!this.currentRun &&
						this.activeExports === 0 &&
						this.activeDialogToken === null
					) {
						this.scheduleIdleCheck(this.quietMs);
					}
				};
				this.batteryListener = onChange;
				battery.addEventListener?.('chargingchange', onChange);
				battery.addEventListener?.('levelchange', onChange);
			})
			.catch(() => undefined);
	}

	private unwatchBattery(): void {
		if (this.batteryRef && this.batteryListener) {
			this.batteryRef.removeEventListener?.('chargingchange', this.batteryListener);
			this.batteryRef.removeEventListener?.('levelchange', this.batteryListener);
		}
		this.batteryRef = null;
		this.batteryListener = null;
	}
}

export const renderAheadController = new RenderAheadController();
