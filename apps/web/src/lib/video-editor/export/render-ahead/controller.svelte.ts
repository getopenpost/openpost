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
import type { RenderAheadPassOptions, RenderAheadPassResult, RenderAheadTarget } from './pass';
import { RENDER_AHEAD_MIN_BATTERY_LEVEL, RENDER_AHEAD_QUIET_MS } from './version';

export type { RenderAheadTarget };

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
	/** Reactive counter bumped whenever a piece lands in storage (updates Export dialog estimate). */
	revision = $state(0);

	private attached: AttachedEditorContext | null = null;
	private activeExports = 0;
	private lastActivityAt = 0;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private currentRun: { mode: 'idle' | 'dialog'; controller: AbortController } | null = null;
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
		this.watchBattery();
		this.scheduleIdleCheck(this.quietMs);
		return () => {
			if (this.attached === context) this.detach();
		};
	}

	detach(): void {
		this.attached = null;
		this.activeDialogToken = null;
		this.clearIdleTimer();
		this.stopCurrentRun();
		this.unwatchBattery();
	}

	/**
	 * Called on pointer, wheel, drag, scrub, edit, or pause activity.
	 * Intentionally O(1) with zero reactive writes or timer churn during playback/dragging.
	 */
	noteActivity(): void {
		this.lastActivityAt = Date.now();
		if (this.currentRun?.mode === 'idle') {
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

	/** Immediately preempt idle render-ahead when playback, scrubbing, or busy tasks start. */
	preemptIdle(): void {
		this.lastActivityAt = Date.now();
		if (this.currentRun?.mode === 'idle') {
			this.stopCurrentRun();
		}
	}

	/** Pause all render-ahead workers (idle and dialog boost) while a real export runs. */
	pauseForExport(): () => void {
		this.activeExports += 1;
		this.clearIdleTimer();
		this.stopCurrentRun();
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.activeExports = Math.max(0, this.activeExports - 1);
			if (this.activeExports === 0 && this.attached && this.activeDialogToken === null) {
				this.lastActivityAt = Date.now();
				this.scheduleIdleCheck(this.quietMs);
			}
		};
	}

	/**
	 * Opening the Export dialog (or changing its shown settings) boosts remaining pieces at full
	 * power. Returns a release handle to call when settings change or the dialog closes.
	 */
	boostDialog(target: RenderAheadTarget): () => void {
		const token = ++this.dialogToken;
		this.activeDialogToken = token;
		this.clearIdleTimer();
		this.stopCurrentRun();

		if (
			this.isEnabled() &&
			this.activeExports === 0 &&
			(this.customRunPass !== undefined || Boolean(globalThis.navigator?.storage?.getDirectory))
		) {
			const controller = new AbortController();
			this.currentRun = { mode: 'dialog', controller };
			void this.executePass({
				target,
				mode: 'dialog',
				signal: controller.signal,
				onPieceSaved: () => {
					this.revision += 1;
				}
			})
				.catch((error) => {
					if (!isAbortError(error)) {
						// Background preparation is best-effort and never surfaces errors.
					}
				})
				.finally(() => {
					if (this.currentRun?.controller === controller) {
						this.currentRun = null;
					}
				});
		}

		return () => {
			if (this.activeDialogToken !== token) return;
			this.activeDialogToken = null;
			this.stopCurrentRun();
			if (this.attached && this.activeExports === 0) {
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

	private stopCurrentRun(): void {
		if (!this.currentRun) return;
		const run = this.currentRun;
		this.currentRun = null;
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

		const project = ctx.project();
		if (!project) return;
		const media = ctx.media();
		const workspaceId = ctx.workspaceId();
		const controller = new AbortController();
		this.currentRun = { mode: 'idle', controller };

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
				}
			});
		} catch (error) {
			if (!isAbortError(error)) {
				// Idle render-ahead never interrupts the editor on transient errors.
			}
		} finally {
			if (this.currentRun?.controller === controller) {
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
