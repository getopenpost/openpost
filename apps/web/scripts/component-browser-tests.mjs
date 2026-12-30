import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A batch is killed if no file finishes for `idleTimeoutMs` (hung test) or if
// the whole process exceeds `batchTimeoutMs` (hard cap safely inside CI's 15m
// job timeout). Resetting the idle timer as files finish avoids killing healthy
// large batches while still failing fast on a hung file and naming the culprit.
const idleTimeoutMs = Number(process.env.OPENPOST_COMPONENT_IDLE_TIMEOUT_MS ?? 180_000);
const batchTimeoutMs = Number(process.env.OPENPOST_COMPONENT_BATCH_TIMEOUT_MS ?? 540_000);
// On CI and explicit shards, keep concurrency at 1 so heavy WebCodecs/GPU tests
// (such as recording-import and property-equivalence) never contend for CPU
// across two Chromium processes and hit per-test timeouts. Instead, eliminate
// cold Vite+Chromium startups by raising the component batch size to 60 (one
// component batch + one isolated routes batch per 4-way shard, with headroom).
function resolveBatchConcurrency(shard) {
	if (process.env.OPENPOST_COMPONENT_BATCH_CONCURRENCY !== undefined) {
		return Number(process.env.OPENPOST_COMPONENT_BATCH_CONCURRENCY);
	}
	return process.env.CI || shard ? 1 : 2;
}

function resolveComponentBatchSize(shard) {
	if (process.env.OPENPOST_COMPONENT_BATCH_SIZE !== undefined) {
		return Number(process.env.OPENPOST_COMPONENT_BATCH_SIZE);
	}
	return process.env.CI || shard ? 60 : 30;
}

// Estimated cold Vite + Chromium startup weight (seconds) used when ordering
// batches for the concurrent worker pool.
const COLD_BOOT_WEIGHT_SECONDS = 25;

// Measured CI test-execution durations (seconds) for the heaviest browser test
// files (>= 2.5s). Unlisted files default to 1s so new files balance
// automatically without maintaining an exhaustive timing table.
export const HEAVY_FILE_WEIGHTS = Object.freeze({
	'src/lib/video-editor/export/render-ahead/property-equivalence.svelte.test.ts': 53.2,
	'src/lib/image-editor/live-page.svelte.test.ts': 24.1,
	'src/lib/components/account-management.svelte.test.ts': 21.3,
	'src/lib/workflows/editor.svelte.test.ts': 14.2,
	'src/lib/video-editor/recorder/recording-import.svelte.test.ts': 11.8,
	'src/lib/video-editor/media/render-execution.svelte.test.ts': 11.2,
	'src/lib/components/social-set-control.svelte.test.ts': 10.0,
	'src/lib/components/compose/link-tracking.svelte.test.ts': 9.7,
	'src/lib/components/account-zernio-dialog.svelte.test.ts': 9.5,
	'src/lib/components/post-builder/ideate-host.svelte.test.ts': 7.3,
	'src/lib/components/ui/panel/panel.svelte.test.ts': 6.7,
	'src/lib/video-editor/components/preview-cut.svelte.test.ts': 6.3,
	'src/lib/video-editor/components/preview-transcript.production.svelte.test.ts': 6.0,
	'src/lib/video-editor/media/export-audio.svelte.test.ts': 5.8,
	'src/lib/video-editor/media/folder-media.svelte.test.ts': 5.3,
	'src/lib/components/destination-settings-dialog.svelte.test.ts': 5.2,
	'src/lib/video-editor/multicam/multicam.svelte.test.ts': 5.0,
	'src/routes/analytics/external-posts-panel.svelte.test.ts': 4.4,
	'src/lib/components/submenu.svelte.test.ts': 3.8,
	'src/lib/components/settings/owner/Customers.svelte.test.ts': 3.7,
	'src/lib/video-editor/components/timeline-panel.svelte.test.ts': 3.6,
	'src/lib/video-editor/definitions/definitions.svelte.test.ts': 3.5,
	'src/lib/components/settings/ScheduleSettingsTab.svelte.test.ts': 3.5,
	'src/routes/video-editor/[id]/page.svelte.test.ts': 3.4,
	'src/lib/video-editor/media/planar-compositor.svelte.test.ts': 3.3,
	'src/routes/query-session-races.svelte.test.ts': 2.9,
	'src/lib/components/account-feature-setup-dialog.svelte.test.ts': 2.8,
	'src/lib/video-editor/media/proxy-client.svelte.test.ts': 2.8,
	'src/lib/video-editor/media/planar-look.svelte.test.ts': 2.7,
	'src/routes/workflows/connections/page.svelte.test.ts': 2.5
});

export function parseShard(value) {
	const raw = String(value ?? '');
	if (!/^\d+\/\d+$/.test(raw)) {
		throw new Error('Invalid Vitest shard');
	}
	const [index, count] = raw.split('/').map(Number);
	if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index < 1 || index > count) {
		throw new Error('Invalid Vitest shard');
	}
	return { index, count };
}

function compareASCII(a, b) {
	return a < b ? -1 : a > b ? 1 : 0;
}

export function fileWeight(file, weights = HEAVY_FILE_WEIGHTS) {
	const value = weights[file];
	return Number.isFinite(value) && value > 0 ? value : 1;
}

export function collectTests(directory) {
	return (
		readdirSync(directory, { recursive: true })
			.map((file) => String(file).split(sep).join('/'))
			// A failed screenshot leaves a folder named after its test file.
			.filter(
				(file) =>
					!file.includes('__screenshots__/') && /\.svelte\.(?:test|spec)\.(?:js|ts)$/.test(file)
			)
			.sort()
			.map((file) => `src/${file}`)
	);
}

/**
 * Longest-processing-time-first bin packing with an optional per-group file
 * capacity cap. Deterministic: ties break on file count, then group index.
 */
export function assignBalancedGroups(
	files,
	groupCount,
	{ maxPerGroup = Infinity, weights = HEAVY_FILE_WEIGHTS, initialLoads } = {}
) {
	if (!Number.isSafeInteger(groupCount) || groupCount < 1) {
		throw new Error('groupCount must be a positive integer');
	}
	const groups = Array.from({ length: groupCount }, (_, idx) => ({
		idx,
		load: initialLoads?.[idx] ?? 0,
		files: []
	}));
	const ordered = [...files].sort(
		(a, b) => fileWeight(b, weights) - fileWeight(a, weights) || compareASCII(a, b)
	);
	for (const file of ordered) {
		let best = null;
		for (const group of groups) {
			if (group.files.length >= maxPerGroup) continue;
			if (
				best === null ||
				group.load < best.load ||
				(group.load === best.load && group.files.length < best.files.length) ||
				(group.load === best.load &&
					group.files.length === best.files.length &&
					group.idx < best.idx)
			) {
				best = group;
			}
		}
		if (best === null) {
			throw new Error('Insufficient capacity while assigning balanced browser test groups');
		}
		best.files.push(file);
		best.load += fileWeight(file, weights);
	}
	return groups.map((group) => group.files.sort());
}

/**
 * Partitions all browser test files jointly across `count` shards so every
 * shard gets balanced route and component weight with zero drops or duplicates.
 */
export function assignShards(files, count, weights = HEAVY_FILE_WEIGHTS) {
	const routes = files.filter((file) => file.startsWith('src/routes/'));
	const components = files.filter((file) => !file.startsWith('src/routes/'));

	const routeGroups =
		routes.length > 0
			? assignBalancedGroups(routes, count, {
					maxPerGroup: Math.ceil(routes.length / count),
					weights
				})
			: Array.from({ length: count }, () => []);

	const routeLoads = routeGroups.map((group) =>
		group.reduce((total, file) => total + fileWeight(file, weights), 0)
	);

	const componentGroups =
		components.length > 0
			? assignBalancedGroups(components, count, {
					maxPerGroup: Math.ceil(components.length / count),
					weights,
					initialLoads: routeLoads
				})
			: Array.from({ length: count }, () => []);

	return Array.from({ length: count }, (_, idx) => ({
		index: idx + 1,
		components: componentGroups[idx],
		routes: routeGroups[idx],
		files: [...componentGroups[idx], ...routeGroups[idx]].sort()
	}));
}

export function selectShard(files, value, weights = HEAVY_FILE_WEIGHTS) {
	const { index, count } = parseShard(value);
	return assignShards(files, count, weights)[index - 1].files;
}

export function batches(files, size, weights = HEAVY_FILE_WEIGHTS) {
	if (files.length === 0) return [];
	const count = Math.ceil(files.length / size);
	const balancedSize = Math.ceil(files.length / count);
	return assignBalancedGroups(files, count, { maxPerGroup: balancedSize, weights });
}

export function planRuns(
	tests,
	{ shard, batchSize = resolveComponentBatchSize(shard), weights = HEAVY_FILE_WEIGHTS } = {}
) {
	let components;
	let routes;
	if (shard !== undefined) {
		const { index, count } = parseShard(shard);
		const assigned = assignShards(tests, count, weights)[index - 1];
		components = assigned.components;
		routes = assigned.routes;
	} else {
		routes = tests.filter((file) => file.startsWith('src/routes/'));
		components = tests.filter((file) => !file.startsWith('src/routes/'));
	}

	const planned = [];
	for (const batch of batches(components, batchSize, weights)) {
		const testWeight = batch.reduce((total, file) => total + fileWeight(file, weights), 0);
		planned.push({
			suite: 'components',
			files: batch,
			estimatedWeight: COLD_BOOT_WEIGHT_SECONDS + testWeight
		});
	}
	if (routes.length > 0) {
		const testWeight = routes.reduce((total, file) => total + fileWeight(file, weights), 0);
		planned.push({
			suite: 'routes',
			files: routes,
			estimatedWeight: COLD_BOOT_WEIGHT_SECONDS + testWeight
		});
	}

	// Schedule the heaviest batches first so concurrent workers finish evenly
	// instead of leaving a large batch running solo at the tail.
	planned.sort(
		(a, b) =>
			b.estimatedWeight - a.estimatedWeight ||
			compareASCII(a.suite, b.suite) ||
			compareASCII(a.files[0] ?? '', b.files[0] ?? '')
	);
	return planned;
}

function i18nIsFresh(webRoot) {
	const generated = join(webRoot, 'src/lib/paraglide/messages.js');
	if (!existsSync(generated)) return false;
	const generatedMtime = statSync(generated).mtimeMs;
	const messagesDir = join(webRoot, 'messages');
	if (!existsSync(messagesDir)) return true;
	for (const entry of readdirSync(messagesDir)) {
		if (statSync(join(messagesDir, entry)).mtimeMs > generatedMtime) return false;
	}
	return true;
}

// Vitest prints each file path once that file finishes (pass or fail). Track
// them from the streamed output so a hung batch reports only unfinished files.
function browserRun(vitest, files, suite, slot) {
	if (files.length === 0) return Promise.resolve();
	const fileSet = new Set(files);
	const finished = new Set();
	let lastSeen;
	const childEnv = {
		...process.env,
		OPENPOST_COMPONENT_TEST_SUITE: suite
	};
	if (slot !== undefined) childEnv.OPENPOST_VITEST_CACHE_SLOT = String(slot);
	const child = spawn(
		process.execPath,
		[vitest, 'run', '--project', 'client', '--isolate', '--maxWorkers=1', ...files],
		{
			detached: true,
			stdio: ['ignore', 'pipe', 'pipe'],
			env: childEnv
		}
	);
	const stop = () => {
		try {
			process.kill(-child.pid, 'SIGKILL');
		} catch {
			child.kill('SIGKILL');
		}
	};
	return new Promise((resolveRun, rejectRun) => {
		let hungReason = null;
		let idleWatchdog;
		const armIdleWatchdog = () => {
			clearTimeout(idleWatchdog);
			idleWatchdog = setTimeout(() => {
				hungReason = `made no progress for ${idleTimeoutMs / 1000}s`;
				stop();
			}, idleTimeoutMs);
		};
		const hardWatchdog = setTimeout(() => {
			hungReason = `exceeded hard cap ${batchTimeoutMs / 1000}s`;
			stop();
		}, batchTimeoutMs);
		armIdleWatchdog();

		const observe = (target) => (chunk) => {
			target.write(chunk);
			const before = finished.size;
			for (const match of String(chunk).matchAll(/src\/\S+?\.svelte\.(?:test|spec)\.(?:js|ts)/g)) {
				lastSeen = match[0];
				if (fileSet.has(lastSeen)) finished.add(lastSeen);
			}
			if (finished.size > before) armIdleWatchdog();
		};
		// Detached children miss the terminal's interrupt; forward it.
		process.once('SIGINT', stop).once('SIGTERM', stop);
		child.stdout.on('data', observe(process.stdout));
		child.stderr.on('data', observe(process.stderr));

		const clearTimers = () => {
			clearTimeout(idleWatchdog);
			clearTimeout(hardWatchdog);
			process.off('SIGINT', stop).off('SIGTERM', stop);
		};
		child.on('error', (error) => {
			clearTimers();
			rejectRun(error);
		});
		child.on('close', (status, signal) => {
			clearTimers();
			if (hungReason) {
				const unfinished = files.filter((file) => !finished.has(file));
				rejectRun(
					new Error(
						[
							`${suite} batch ${hungReason} and was killed.`,
							`Unfinished files:\n  ${unfinished.join('\n  ')}`,
							...(lastSeen ? [`Last file reported: ${lastSeen}`] : []),
							`Batch:\n  ${files.join('\n  ')}`
						].join('\n')
					)
				);
			} else if (signal) rejectRun(new Error(`vitest exited with signal ${signal}`));
			else if (status !== 0) rejectRun(new Error(`vitest exited with status ${status}`));
			else resolveRun();
		});
	});
}

async function runPool(jobs, concurrency) {
	let cursor = 0;
	let firstError = null;
	const workerCount = Math.max(1, Math.min(concurrency, jobs.length));
	const worker = async (slot) => {
		while (!firstError) {
			const index = cursor++;
			if (index >= jobs.length) return;
			try {
				await jobs[index](workerCount > 1 ? slot : undefined);
			} catch (error) {
				firstError ??= error;
				return;
			}
		}
	};
	await Promise.all(Array.from({ length: workerCount }, (_, slot) => worker(slot)));
	if (firstError) throw firstError;
}

const isMain =
	process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
	const rawArgs = process.argv.slice(2);
	const isShard = rawArgs.length === 1 && /^\d+\/\d+$/.test(rawArgs[0]);
	const explicitFiles = !isShard && rawArgs.length > 0 ? rawArgs : null;
	const shard = isShard ? rawArgs[0] : undefined;
	if (shard !== undefined) parseShard(shard);

	const require = createRequire(import.meta.url);
	const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
	const webRoot = fileURLToPath(new URL('..', import.meta.url));
	const srcDirectory = fileURLToPath(new URL('../src/', import.meta.url));

	if (!i18nIsFresh(webRoot)) {
		const i18n = spawnSync('bun', ['run', 'generate:i18n'], { cwd: webRoot, stdio: 'inherit' });
		if (i18n.status !== 0) throw new Error('generate:i18n failed');
	}

	const tests = explicitFiles ?? collectTests(srcDirectory);
	const planned = planRuns(tests, { shard, batchSize: resolveComponentBatchSize(shard) });
	const jobs = planned.map((run) => (slot) => browserRun(vitest, run.files, run.suite, slot));

	try {
		await runPool(jobs, resolveBatchConcurrency(shard));
	} catch (error) {
		console.error(`\n${error.message}`);
		process.exit(1);
	}
}
