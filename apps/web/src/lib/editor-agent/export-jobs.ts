/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- Video and image exporters return distinct artifact records; the job boundary preserves the result and catches unknown renderer failures. */
export type EditorExportStatus = 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled';

export interface EditorExportJob {
	export_id: string;
	project_id: string;
	revision: string;
	status: EditorExportStatus;
	progress: number;
	/** Time left at the average speed so far, once there is enough progress to tell. */
	eta_seconds?: number;
	phase?: string;
	result?: Record<string, unknown>;
	error?: string;
	started_at: string;
	finished_at?: string;
}

const jobs = new Map<
	string,
	{ job: EditorExportJob; controller: AbortController; settled: Promise<void> }
>();
const maxRetainedJobs = 20;
const maxStatusWaitMs = 8_000;

export function startEditorExport(
	projectID: string,
	revision: string,
	run: (
		signal: AbortSignal,
		progress: (fraction: number, phase?: string) => void
	) => Promise<Record<string, unknown>>
): EditorExportJob {
	const controller = new AbortController();
	const job: EditorExportJob = {
		export_id: crypto.randomUUID(),
		project_id: projectID,
		revision,
		status: 'running',
		progress: 0,
		started_at: new Date().toISOString()
	};
	let resolveSettled!: () => void;
	const settled = new Promise<void>((resolve) => {
		resolveSettled = resolve;
	});
	jobs.set(job.export_id, { job, controller, settled });
	for (const [id, entry] of jobs) {
		if (jobs.size <= maxRetainedJobs) break;
		if (entry.job.status !== 'running' && entry.job.status !== 'cancelling') jobs.delete(id);
	}
	void run(controller.signal, (fraction, phase) => {
		if (job.status !== 'running' && job.status !== 'cancelling') return;
		job.progress = Math.max(0, Math.min(1, fraction));
		job.phase = phase;
	})
		.then((result) => {
			if (job.status !== 'running' && job.status !== 'cancelling') return;
			job.status = 'completed';
			job.progress = 1;
			job.result = result;
			job.finished_at = new Date().toISOString();
		})
		.catch((error: unknown) => {
			if (job.status !== 'running' && job.status !== 'cancelling') return;
			job.status = controller.signal.aborted ? 'cancelled' : 'failed';
			job.error = error instanceof Error ? error.message : 'Export failed';
			job.finished_at = new Date().toISOString();
		})
		.finally(() => resolveSettled());
	return { ...job };
}

/** Whether an agent export still reads source files in this tab. */
export function hasActiveEditorExport(): boolean {
	return [...jobs.values()].some(
		({ job }) => job.status === 'running' || job.status === 'cancelling'
	);
}

function remainingSeconds(job: EditorExportJob): number | undefined {
	if (job.status !== 'running' || job.progress < 0.01) return undefined;
	const elapsed = (Date.now() - Date.parse(job.started_at)) / 1000;
	return Math.round((elapsed * (1 - job.progress)) / job.progress);
}

export function editorExportStatus(projectID: string, exportID: string): EditorExportJob | null {
	const job = jobs.get(exportID)?.job;
	return job?.project_id === projectID ? { ...job, eta_seconds: remainingSeconds(job) } : null;
}

/** Waits up to waitMs for an in-flight export to settle before returning its status. */
export async function waitForEditorExportStatus(
	projectID: string,
	exportID: string,
	waitMs: number
): Promise<EditorExportJob | null> {
	const entry = jobs.get(exportID);
	if (!entry || entry.job.project_id !== projectID) return null;
	const bounded = Math.min(maxStatusWaitMs, Math.max(0, Math.floor(waitMs)));
	if (bounded > 0 && (entry.job.status === 'running' || entry.job.status === 'cancelling')) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			entry.settled,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, bounded);
			})
		]);
		clearTimeout(timer);
	}
	return editorExportStatus(projectID, exportID);
}

export function cancelEditorExport(projectID: string, exportID: string): EditorExportJob | null {
	const entry = jobs.get(exportID);
	if (!entry || entry.job.project_id !== projectID) return null;
	if (entry.job.status === 'running') {
		entry.controller.abort();
		entry.job.status = 'cancelling';
	}
	return { ...entry.job };
}
