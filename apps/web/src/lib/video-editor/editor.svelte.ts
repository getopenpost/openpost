/**
 * Editor session: binds one project to the timeline store, media pool,
 * and autosave. One instance per open editor route.
 *
 * Playback uses the preview Clock; frame changes move the playhead signals
 * (preview/playhead.svelte.ts): a frame-rate signal for the preview and a
 * parked frame for every other panel.
 */

import { registerCloudExportProject } from './workspace-fs/export-storage';
import { createLogger } from '@openpost/editor-shared/workspace';
import { getMediaForProject } from './workspace-fs/project-media';
import { getProject, ProjectNotFoundError, updateProject } from './workspace-fs/projects';
import type { AnimationPreset, Project, ProjectFontAsset } from './project/types';
import type { CustomDefinition } from './definitions/types';
import type { ProjectReview } from './review/types';
import { cloneAnimationPreset, normalizeAnimationPresets } from './project/animation-presets';
import { timelineStore } from './timeline/stores/timeline-store.svelte';
import { commandHistory } from './timeline/commands/command-store.svelte';
import { Clock } from './preview/clock';
import { playhead } from './preview/playhead.svelte';
import { resumeAudioMixer } from './audio/audio-mixer';
import { mediaPool } from './media/pool.svelte';
import { sceneBrowser } from './media/scene-search/scene-browser.svelte';
import { clearLoadedTimelineCheckMeasurements } from './timeline/check-measurements-state';
import { sequenceStore } from './sequences/sequence-store.svelte';
import {
	readSequenceView,
	writeSequenceView,
	type SequenceView
} from './sequences/sequence-view-storage';
import { editorSettings } from './settings/editor-settings.svelte';
import { renderAheadController } from './export/render-ahead/controller.svelte';
import {
	DEFAULT_MOTION_GENERATOR_SETTINGS,
	type MotionGeneratorSettings
} from './timeline/motion-generator';
import type { MotionPresetApplyMode } from './timeline/actions/motion-presets';
import { PeriodicAutosaveController } from './settings/periodic-autosave';
import { getNextShuttleRate, type ShuttleDirection } from './preview/shuttle';
import { unsupportedProjectSchemaVersion } from './project/project-editability';
import { migrateProjectDocument } from './project/defaults';
import { loadProjectFontAssets } from './typography/project-font-assets';
import { m } from '#lib/paraglide/messages.js';
import { showToast } from '#lib/toast.ts';
import { toUserMessage } from '#lib/errors.ts';
import {
	CloudVideoProjectConflictError,
	CloudVideoProjectRepository,
	type CloudVideoProject
} from './cloud/project-repository';

interface ReactiveTransportState {
	playing: boolean;
	rate: number;
	mode: 'normal' | 'shuttle';
}

const logger = createLogger('EditorSession');

class EditorSession {
	private projectState = $state.raw<Project | null>(null);
	private unsubscribePlayhead: (() => void) | null = null;
	loading = $state(true);
	loadError = $state('');
	saving = $state(false);
	saveError = $state('');
	private saveErrorCause = '';
	saveConflict = $state(false);
	localConflict = $state.raw<Project | null>(null);
	projectDirty = $state(false);
	/** When the project was last stored in this session, for the status chip. */
	lastSavedAt = $state<number | null>(null);
	missingFontAssetIds = $state<string[]>([]);
	motionPresetApplication = $state<{
		mode: MotionPresetApplyMode;
		settings: MotionGeneratorSettings;
	}>({
		mode: 'replace',
		settings: { ...DEFAULT_MOTION_GENERATOR_SETTINGS }
	});

	clock = new Clock({ fps: 30, canSeek: () => !timelineStore.seekLocked });
	private transport = $state<ReactiveTransportState>({
		playing: false,
		rate: 1,
		mode: 'normal'
	});

	private loadGeneration = 0;
	private projectId: string | null = null;
	private cloudWorkspaceId = '';
	private cloudProject: CloudVideoProject<Project> | null = null;
	private cloudRepository: CloudVideoProjectRepository<Project> | null = null;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private saveRequested = false;
	private saveLoop: Promise<void> | null = null;
	private lastInteractionAt = 0;

	/** Mark recent pointer/wheel/scroll/input activity so idle background jobs wait. */
	markUserActivity(): void {
		this.lastInteractionAt = Date.now();
		renderAheadController.noteActivity();
	}
	private readonly periodicAutosave = new PeriodicAutosaveController(
		() => timelineStore.isDirty || this.projectDirty,
		() => this.saveNow(),
		(error) => {
			if (error instanceof ProjectNotFoundError) return 'stop';
		}
	);

	// Memoised so readers get a stable object and hot paths never re-spread it.
	private projectView = $derived(
		this.projectState ? { ...this.projectState, metadata: sequenceStore.rootResolution } : null
	);

	get project(): Project | null {
		return this.projectView;
	}

	set project(project: Project | null) {
		if (project && !this.unsubscribePlayhead) {
			this.unsubscribePlayhead = commandHistory.onPlayheadReconciled((frame) =>
				this.clock.seek(frame)
			);
		} else if (!project) {
			this.unsubscribePlayhead?.();
			this.unsubscribePlayhead = null;
		}
		this.projectState = project;
		if (project) sequenceStore._setRootResolution(project.metadata);
	}

	constructor() {
		this.clock.on('framechange', (frame) => {
			playhead.set(frame, this.clock.isPlaying);
			if (!this.clock.isPlaying) renderAheadController.noteActivity();
		});
		this.clock.on('play', () => {
			this.transport.playing = true;
			renderAheadController.preemptIdle();
		});
		this.clock.on('pause', () => {
			playhead.park();
			this.transport.playing = false;
			renderAheadController.noteActivity();
		});
		this.clock.on('ratechange', () => (this.transport.rate = this.clock.playbackRate));
		this.clock.on('ended', () => {
			this.clock.setRate(1);
			this.transport.mode = 'normal';
			renderAheadController.noteActivity();
		});
	}

	get storageWorkspaceId(): string {
		return this.projectState ? this.cloudWorkspaceId : '';
	}

	get isPlaying(): boolean {
		return this.transport.playing;
	}

	get playbackRate(): number {
		return this.transport.rate;
	}

	get transportMode(): 'normal' | 'shuttle' {
		return this.transport.mode;
	}

	get fps(): number {
		return this.projectState ? timelineStore.fps : 30;
	}

	cancelLoad(): void {
		this.loadGeneration++;
	}

	async load(projectId: string, cloudWorkspaceId = ''): Promise<void> {
		const generation = ++this.loadGeneration;
		this.loading = true;
		this.loadError = '';
		try {
			// A conflict reload deliberately replaces the same document. A different
			// document must wait until the previous edits have reached storage.
			if (
				this.projectId &&
				(this.projectId !== projectId || this.cloudWorkspaceId !== cloudWorkspaceId)
			) {
				await this.flushAutosave();
			}
			if (this.saveLoop) await this.saveLoop;
			if (generation !== this.loadGeneration) return;
			await this.openProject(projectId, cloudWorkspaceId, generation);
		} catch (error) {
			if (generation === this.loadGeneration)
				this.loadError = error instanceof Error ? error.message : String(error);
		} finally {
			if (generation === this.loadGeneration) this.loading = false;
		}
	}

	private resetProject(projectId: string, cloudWorkspaceId: string): void {
		if (cloudWorkspaceId) registerCloudExportProject(projectId, cloudWorkspaceId);
		this.stopAutosaveTimers();
		this.motionPresetApplication = {
			mode: 'replace',
			settings: { ...DEFAULT_MOTION_GENERATOR_SETTINGS }
		};
		this.project = null;
		this.projectId = projectId;
		this.cloudWorkspaceId = cloudWorkspaceId;
		this.cloudRepository = cloudWorkspaceId
			? new CloudVideoProjectRepository<Project>(cloudWorkspaceId)
			: null;
		this.cloudProject = null;
		this.saveError = '';
		this.saveConflict = false;
		this.localConflict = null;
		this.projectDirty = false;
		this.saveRequested = false;
		this.missingFontAssetIds = [];
		sceneBrowser.reset();
		clearLoadedTimelineCheckMeasurements();
		mediaPool.clear();
	}

	private async openProject(
		projectId: string,
		cloudWorkspaceId: string,
		generation: number
	): Promise<void> {
		this.resetProject(projectId, cloudWorkspaceId);
		const repository = this.cloudRepository;
		if (repository) {
			try {
				const results = await repository.flush(projectId);
				if (results.some((result) => result.outcome === 'conflict'))
					showToast(m.video_editor_conflict_title(), 'warning');
			} catch (error) {
				showToast(toUserMessage(error, m.video_editor_save_failed_detail()), 'error');
			}
			if (generation !== this.loadGeneration) return;
		}
		const cloudProject = repository ? await repository.get(projectId) : null;
		let project = cloudProject?.document ?? (await getProject(projectId));
		if (generation !== this.loadGeneration) return;
		if (!project) {
			this.loadError = 'Project not found';
			return;
		}
		const unsupportedSchema = unsupportedProjectSchemaVersion(project);
		if (unsupportedSchema !== null) {
			this.project = null;
			this.loadError = m.video_editor_project_newer_schema({
				version: String(unsupportedSchema)
			});
			return;
		}
		const migration = cloudProject ? migrateProjectDocument(project) : null;
		if (migration) project = migration.project;
		const { openDefinitions } = await import('./definitions/open');
		if (generation !== this.loadGeneration) return;
		openDefinitions(project);
		this.restoreTimeline(project, cloudProject, projectId, cloudWorkspaceId);
		await this.restoreMedia(projectId, project, generation);
		if (generation !== this.loadGeneration) return;
		this.requestPoster(project);
		this.configurePeriodicAutosave();
		if (migration?.migrated) {
			this.projectDirty = true;
			this.scheduleAutosave();
		}
	}

	private async restoreMedia(
		projectId: string,
		project: Project,
		generation: number
	): Promise<void> {
		const media =
			this.cloudProject && this.cloudRepository
				? await this.cloudRepository.listMedia(projectId)
				: await getMediaForProject(projectId, project);
		if (generation !== this.loadGeneration) return;
		mediaPool.loadAll(media);
		if (media.some((entry) => entry.fileRefreshedAt !== undefined)) {
			const { fitClipsToRefreshedFiles } = await import('./timeline/actions/refreshed-clips');
			if (generation !== this.loadGeneration) return;
			if (fitClipsToRefreshedFiles(media)) this.scheduleAutosave();
		}
		const missing = await loadProjectFontAssets(project, media);
		if (generation !== this.loadGeneration) return;
		this.missingFontAssetIds = missing;
		if (this.missingFontAssetIds.length > 0) {
			logger.warn(`Could not restore ${this.missingFontAssetIds.length} project font asset(s)`);
		}
	}

	private restoreTimeline(
		project: Project,
		cloudProject: CloudVideoProject<Project> | null,
		projectId: string,
		cloudWorkspaceId: string
	): void {
		this.project = {
			...project,
			animationPresets: normalizeAnimationPresets(project.animationPresets)
		};
		this.cloudProject = cloudProject;
		this.lastSavedAt = project.updatedAt > 0 ? project.updatedAt : null;
		commandHistory.clearHistory();
		sequenceStore.load(project.timeline ?? { tracks: [], items: [] }, project.metadata);
		const savedView = readSequenceView(projectId, cloudWorkspaceId);
		const restoredSequenceId =
			savedView?.editSequenceId !== undefined
				? savedView.editSequenceId
				: (savedView?.activeSequenceId ?? null);
		if (restoredSequenceId) sequenceStore.promoteToTab(restoredSequenceId);
		sequenceStore.switchTo(restoredSequenceId);
		if (savedView?.currentFrame !== undefined)
			timelineStore._setCurrentFrame(savedView.currentFrame);
		if (savedView?.zoomLevel !== undefined) timelineStore._setZoomLevel(savedView.zoomLevel);
		if (savedView?.scrollPosition !== undefined)
			timelineStore._setScrollPosition(savedView.scrollPosition);
		this.restoredLeftPanel = savedView?.leftPanel;
		timelineStore._setSnapEnabled(editorSettings.snapByDefault);
		timelineStore._setMaxUndoHistory(editorSettings.maxUndoHistory);
		// Loading the stored timeline is not an edit; only later changes need saving.
		timelineStore._clearDirty();
		this.syncTimelineClock();
	}

	restoredLeftPanel: string | undefined;
	private sequenceViewTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingSequenceView: {
		projectId: string;
		cloudWorkspaceId: string;
		view: SequenceView;
	} | null = null;

	rememberActiveSequence(sequenceId: string | null, leftPanel?: string): void {
		if (!this.projectId || this.loading || this.loadError || this.isPlaying) return;
		// Read reactive timeline fields synchronously so callers inside $effect track them,
		// then debounce the synchronous localStorage write across rapid scroll/zoom/scrub frames.
		const view: SequenceView = {
			activeSequenceId: sequenceId,
			currentFrame: timelineStore.currentFrame,
			zoomLevel: timelineStore.zoomLevel,
			scrollPosition: timelineStore.scrollPosition,
			leftPanel
		};
		this.pendingSequenceView = {
			projectId: this.projectId,
			cloudWorkspaceId: this.cloudWorkspaceId,
			view
		};
		if (this.sequenceViewTimer !== null) clearTimeout(this.sequenceViewTimer);
		this.sequenceViewTimer = setTimeout(() => {
			this.flushSequenceView();
		}, 250);
	}

	flushSequenceView(): void {
		if (this.sequenceViewTimer !== null) {
			clearTimeout(this.sequenceViewTimer);
			this.sequenceViewTimer = null;
		}
		const pending = this.pendingSequenceView;
		if (!pending) return;
		this.pendingSequenceView = null;
		writeSequenceView(pending.projectId, pending.cloudWorkspaceId, pending.view);
	}

	syncTimelineClock(): void {
		this.clock.setFps(this.fps);
		this.clock.seek(timelineStore.currentFrame);
	}

	startPlayback(range?: { start: number; end: number; loop?: boolean }): void {
		resumeAudioMixer();
		this.transport.mode = 'normal';
		this.clock.setRate(1);
		this.clock.play(
			range ? { range: { start: range.start, end: range.end }, loop: range.loop } : undefined
		);
	}

	/** Plays a chosen animation once. Leaves a video that is already playing, and reduced motion, alone. */
	previewRange(range: { start: number; end: number }): void {
		if (this.clock.isPlaying) return;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		this.clock.seek(range.start);
		this.startPlayback(range);
	}

	shuttlePlayback(
		direction: ShuttleDirection,
		range: { start: number; end: number; loop?: boolean }
	): void {
		resumeAudioMixer();
		const nextRate = this.clock.isPlaying
			? getNextShuttleRate(this.clock.playbackRate, direction)
			: direction;
		this.transport.mode = 'shuttle';
		this.clock.setRate(nextRate);
		if (!this.clock.isPlaying) {
			this.clock.play({
				range: { start: range.start, end: range.end },
				loop: range.loop
			});
		}
	}

	pausePlayback(): void {
		this.clock.pause();
		this.clock.setRate(1);
		this.transport.mode = 'normal';
	}

	stopPlayback(): void {
		this.pausePlayback();
		this.clock.seek(0);
	}

	scheduleAutosave(): void {
		if (!this.projectId) return;
		this.lastInteractionAt = Date.now();
		renderAheadController.noteActivity();
		this.saveRequested = true;
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			void this.saveNow().catch(() => undefined);
		}, 800);
	}

	configurePeriodicAutosave(): void {
		if (!this.projectId) return;
		this.periodicAutosave.configure(editorSettings.autoSaveIntervalMinutes);
	}

	/** Edits that are not yet stored: unsaved, saving, or a save that failed. */
	get hasUnsavedWork(): boolean {
		return timelineStore.isDirty || this.projectDirty || this.saving || this.saveError !== '';
	}

	async flushAutosave(): Promise<void> {
		this.flushSequenceView();
		if (!this.saveRequested && !timelineStore.isDirty && !this.projectDirty) return;
		await this.saveNow();
	}

	stopAutosaveTimers(): void {
		this.flushSequenceView();
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = null;
		this.periodicAutosave.stop();
	}

	saveAnimationPreset(preset: AnimationPreset): void {
		if (!this.project) return;
		const next = [
			...(this.project.animationPresets ?? []).filter((entry) => entry.id !== preset.id),
			cloneAnimationPreset(preset)
		].toSorted((left, right) => right.createdAt - left.createdAt);
		this.project = { ...this.project, animationPresets: next };
		this.projectDirty = true;
		this.scheduleAutosave();
	}

	deleteAnimationPreset(presetId: string): void {
		if (!this.project) return;
		const next = (this.project.animationPresets ?? []).filter((preset) => preset.id !== presetId);
		if (next.length === (this.project.animationPresets ?? []).length) return;
		this.project = { ...this.project, animationPresets: next };
		this.projectDirty = true;
		this.scheduleAutosave();
	}

	setDefinitions(definitions: CustomDefinition[]): void {
		if (!this.projectState) return;
		this.projectState = { ...this.projectState, definitions };
		this.projectDirty = true;
		this.scheduleAutosave();
	}

	/** Notes and approvals. They are saved, but they are not edits. */
	setReview(review: ProjectReview): void {
		if (!this.projectState) return;
		this.projectState = { ...this.projectState, review };
		this.projectDirty = true;
		this.scheduleAutosave();
	}

	registerProjectFontAsset(asset: ProjectFontAsset): void {
		if (!this.projectState) return;
		const current = this.projectState.fontAssets ?? [];
		const previous = current.find((entry) => entry.id === asset.id);
		if (previous && JSON.stringify(previous) === JSON.stringify(asset)) return;
		this.projectState = {
			...this.projectState,
			fontAssets: [...current.filter((entry) => entry.id !== asset.id), { ...asset }]
		};
		this.projectDirty = true;
		this.scheduleAutosave();
	}

	/** Splits and trims snap to source keyframes in this project; the Quick trim preset turns it on. */
	get snapCutsToKeyframes(): boolean {
		return this.projectState?.snapCutsToKeyframes === true;
	}

	setSnapCutsToKeyframes(enabled: boolean): void {
		if (!this.projectState || this.snapCutsToKeyframes === enabled) return;
		this.projectState = {
			...this.projectState,
			snapCutsToKeyframes: enabled || undefined
		};
		this.projectDirty = true;
		this.scheduleAutosave();
	}

	/** The project opens in Quick trim until the person leaves it for the full editor. */
	get quickTrim(): boolean {
		return this.projectState?.quickTrim === true;
	}

	setQuickTrim(enabled: boolean): void {
		if (!this.projectState || this.quickTrim === enabled) return;
		this.projectState = { ...this.projectState, quickTrim: enabled || undefined };
		this.projectDirty = true;
		this.scheduleAutosave();
	}

	renameProject(name: string): void {
		if (!this.projectState || this.projectState.name === name) return;
		this.projectState = { ...this.projectState, name };
		this.projectDirty = true;
		this.scheduleAutosave();
	}

	async saveNow(): Promise<void> {
		if (!this.projectId || !this.project) return;
		this.saveRequested = true;
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = null;
		if (!this.saveLoop) {
			const loop = this.drainSaves();
			this.saveLoop = loop;
			void loop.then(
				() => {
					if (this.saveLoop === loop) this.saveLoop = null;
				},
				() => {
					if (this.saveLoop === loop) this.saveLoop = null;
				}
			);
		}
		return this.saveLoop;
	}

	/** Keeps the start page poster current; it renders at idle time and only when its content changed. */
	private requestPoster(project: Project): void {
		const projectId = this.projectId;
		const workspaceId = this.cloudWorkspaceId;
		if (!projectId) return;
		void import('./project/project-poster-runtime')
			.then((poster) =>
				poster.requestProjectPoster(
					workspaceId
						? poster.cloudProjectPosterTarget(workspaceId, projectId)
						: poster.localProjectPosterTarget(projectId),
					project,
					{ busy: () => this.isPlaying || Date.now() - this.lastInteractionAt < 4000 }
				)
			)
			.catch((error) => logger.warn('could not request the project poster', error));
	}

	private async drainSaves(): Promise<void> {
		while (this.saveRequested) {
			this.saveRequested = false;
			this.saving = true;
			try {
				const projectId = this.projectId;
				const project = this.project;
				if (!projectId || !project) return;
				const timeline = sequenceStore.projectTimeline();
				const updates: Partial<Project> = {
					name: project.name,
					duration:
						timeline.items.reduce(
							(max, item) => Math.max(max, item.from + item.durationInFrames),
							0
						) / project.metadata.fps,
					timeline,
					metadata: project.metadata,
					animationPresets: project.animationPresets,
					definitions: project.definitions,
					fontAssets: project.fontAssets,
					review: project.review,
					snapCutsToKeyframes: project.snapCutsToKeyframes,
					quickTrim: project.quickTrim
				};
				if (this.cloudProject && this.cloudRepository) {
					const nextProject = {
						...project,
						...updates,
						id: projectId,
						updatedAt: Date.now()
					};
					await this.cloudRepository.save(this.cloudProject, nextProject);
					// The canvas, names, notes and definitions can change while the save runs. The newest
					// ones stay, and a project closed meanwhile stays closed.
					if (this.projectId !== projectId || !this.project) return;
					this.project = {
						...this.project,
						timeline: nextProject.timeline,
						duration: nextProject.duration,
						updatedAt: nextProject.updatedAt
					};
					this.requestPoster(nextProject);
				} else {
					const saved = await updateProject(projectId, updates, { base: project });
					this.requestPoster(saved);
				}
				this.saveError = '';
				this.saveConflict = false;
				this.localConflict = null;
				this.lastSavedAt = Date.now();
				if (!this.saveRequested) {
					timelineStore._clearDirty();
					this.projectDirty = false;
				}
			} catch (error) {
				// Every edit tries again. Writing the message reports the error, so do it once per cause.
				const cause = String(error);
				if (!this.saveError || cause !== this.saveErrorCause) {
					this.saveErrorCause = cause;
					this.saveError = toUserMessage(error, m.video_editor_save_failed_detail());
				}
				if (error instanceof CloudVideoProjectConflictError) {
					this.saveConflict = true;
					this.localConflict = error.conflictId ? null : error.localDocument;
				}
				throw error;
			} finally {
				this.saving = false;
			}
		}
	}
}

export const editorSession = new EditorSession();
