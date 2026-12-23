import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rawArgs = process.argv.slice(2);
const isShard = rawArgs.length === 1 && /^\d+\/\d+$/.test(rawArgs[0]);
const explicitFiles = !isShard && rawArgs.length > 0 ? rawArgs : null;
const shard = isShard ? rawArgs[0] : undefined;
if (shard !== undefined) {
	const [index, count] = shard.split('/').map(Number);
	if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index < 1 || index > count)
		throw new Error('Invalid Vitest shard');
}

// A healthy batch finishes in well under a minute. A batch that outlives the
// watchdog is hung, usually on one file that never settles; fail fast and name
// it instead of letting the CI job time out without a culprit.
const batchTimeoutMs = Number(process.env.OPENPOST_COMPONENT_BATCH_TIMEOUT_MS ?? 240_000);
// Locally run up to 2 Chromium batches concurrently (instead of 13 sequential
// cold launches). CI shards already parallelize across jobs.
const maxConcurrentBatches = Number(
	process.env.OPENPOST_COMPONENT_BATCH_CONCURRENCY ?? (process.env.CI || shard ? 1 : 2)
);
const componentBatchSize = process.env.CI || shard ? 12 : 20;

const require = createRequire(import.meta.url);
const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');

function collectTests(directory) {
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

function selectShard(files, value) {
	const [index, count] = value.split('/').map(Number);
	return files.filter((_, position) => position % count === index - 1);
}

function batches(files, size) {
	if (files.length === 0) return [];
	const count = Math.ceil(files.length / size);
	const balancedSize = Math.ceil(files.length / count);
	const result = [];
	for (let index = 0; index < files.length; index += balancedSize)
		result.push(files.slice(index, index + balancedSize));
	return result;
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
function browserRun(files, suite, slot) {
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
	const observe = (target) => (chunk) => {
		target.write(chunk);
		for (const match of String(chunk).matchAll(/src\/\S+?\.svelte\.(?:test|spec)\.(?:js|ts)/g)) {
			lastSeen = match[0];
			if (fileSet.has(lastSeen)) finished.add(lastSeen);
		}
	};
	const stop = () => {
		try {
			process.kill(-child.pid, 'SIGKILL');
		} catch {
			child.kill('SIGKILL');
		}
	};
	// Detached children miss the terminal's interrupt; forward it.
	process.once('SIGINT', stop).once('SIGTERM', stop);
	child.stdout.on('data', observe(process.stdout));
	child.stderr.on('data', observe(process.stderr));

	return new Promise((resolve, reject) => {
		let hung = false;
		const watchdog = setTimeout(() => {
			hung = true;
			stop();
		}, batchTimeoutMs);
		child.on('error', (error) => {
			clearTimeout(watchdog);
			process.off('SIGINT', stop).off('SIGTERM', stop);
			reject(error);
		});
		child.on('close', (status, signal) => {
			clearTimeout(watchdog);
			process.off('SIGINT', stop).off('SIGTERM', stop);
			if (hung) {
				const unfinished = files.filter((file) => !finished.has(file));
				reject(
					new Error(
						[
							`${suite} batch exceeded ${batchTimeoutMs / 1000}s and was killed.`,
							`Unfinished files:\n  ${unfinished.join('\n  ')}`,
							...(lastSeen ? [`Last file reported: ${lastSeen}`] : []),
							`Batch:\n  ${files.join('\n  ')}`
						].join('\n')
					)
				);
			} else if (signal) reject(new Error(`vitest exited with signal ${signal}`));
			else if (status !== 0) reject(new Error(`vitest exited with status ${status}`));
			else resolve();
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

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const srcDirectory = fileURLToPath(new URL('../src/', import.meta.url));

if (!i18nIsFresh(webRoot)) {
	const i18n = spawnSync('bun', ['run', 'generate:i18n'], { cwd: webRoot, stdio: 'inherit' });
	if (i18n.status !== 0) throw new Error('generate:i18n failed');
}

const tests = explicitFiles ?? collectTests(srcDirectory);
const routes = tests.filter((file) => file.startsWith('src/routes/'));
const dialogs = tests.filter(
	(file) =>
		!file.startsWith('src/routes/') &&
		/(?:^|\/)(?:[^/]*-delete-dialog|delete-account-dialog)\.svelte\.(?:test|spec)\.(?:js|ts)$/.test(
			file
		)
);
const components = tests.filter((file) => !routes.includes(file) && !dialogs.includes(file));

// Native dialogs, route initialization, and worker- or GPU-backed editor tests
// get separate browser module runners. Component files run in bounded batches
// so one long-lived Chromium page cannot exhaust memory before its final file.
// Schedule the largest batches first so concurrent workers finish evenly instead
// of leaving a large route batch running solo at the tail.
const jobs = [];
if (shard !== undefined) {
	for (const batch of batches(selectShard(components, shard), componentBatchSize)) {
		jobs.push((slot) => browserRun(batch, 'components', slot));
	}
	const r = selectShard(routes, shard);
	if (r.length) jobs.push((slot) => browserRun(r, 'routes', slot));
	const d = selectShard(dialogs, shard);
	if (d.length) jobs.push((slot) => browserRun(d, 'dialogs', slot));
} else {
	for (const batch of batches(components, componentBatchSize)) {
		jobs.push((slot) => browserRun(batch, 'components', slot));
	}
	if (routes.length) jobs.push((slot) => browserRun(routes, 'routes', slot));
	if (dialogs.length) jobs.push((slot) => browserRun(dialogs, 'dialogs', slot));
}

try {
	await runPool(jobs, maxConcurrentBatches);
} catch (error) {
	console.error(`\n${error.message}`);
	process.exit(1);
}
