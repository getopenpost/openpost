// A hung step used to block a task for hours. Keep a bounded default.
export const DEFAULT_STEP_TIMEOUT_MS = 30 * 60_000;

const activeProcessGroups = new Set();
let stopping = false;
const SERVER_DRAIN_MS = 30_000;
const OUTPUT_DRAIN_MS = 1_000;

function killProcessGroup(group, signal) {
  try {
    process.kill(-group, signal);
    return true;
  } catch {
    return false;
  }
}

async function stopProcessGroup(group) {
  killProcessGroup(group, "SIGKILL");
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline && killProcessGroup(group, 0)) {
    await Bun.sleep(20);
  }
}

async function terminateProcessGroup(group) {
  if (!killProcessGroup(group, "SIGTERM")) return;
  // The API drains for up to ten seconds before it starts stopping PostgreSQL.
  const deadline = Date.now() + SERVER_DRAIN_MS;
  while (Date.now() < deadline && killProcessGroup(group, 0)) await Bun.sleep(50);
  if (killProcessGroup(group, 0)) await stopProcessGroup(group);
}

function stopActiveProcessGroups() {
  for (const group of activeProcessGroups) killProcessGroup(group, "SIGKILL");
}

process.on("exit", stopActiveProcessGroups);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    stopping = true;
    // Let the API stop its bundled PostgreSQL child before forcing any stragglers out.
    await Promise.all([...activeProcessGroups].map(terminateProcessGroup));
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}

// Never attach stdin unless a step explicitly supplies input, so a missing
// binary cannot sit on an install prompt. Steps own their process group so a
// timed-out build cannot leave descendants writing generated output after the
// step reports that it stopped.
export async function spawnTaskProcess(argv, options = {}, signal) {
  if (signal?.aborted) return 1;
  const timeoutMs = options.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const drainTimeoutMs = options.drainTimeoutMs ?? OUTPUT_DRAIN_MS;
  const child = Bun.spawn(argv, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdin: options.input === undefined ? "ignore" : new Blob([options.input]),
    stdout: options.onOutput ? "pipe" : "inherit",
    stderr: options.onOutput ? "pipe" : "inherit",
    detached: true,
  });
  const readers = options.onOutput ? [child.stdout.getReader(), child.stderr.getReader()] : [];
  let activeReaders = readers.length;
  let drainExpired = false;
  const cancelReaders = () => {
    drainExpired = true;
    return Promise.all(readers.map((reader) => reader.cancel().catch(() => {})));
  };
  const output = options.onOutput
    ? Promise.all(
        readers.map(async (reader) => {
          const decoder = new TextDecoder();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              options.onOutput(decoder.decode(value, { stream: true }));
            }
            if (!drainExpired) {
              const tail = decoder.decode();
              if (tail) options.onOutput(tail);
            }
          } catch (error) {
            if (!drainExpired) throw error;
          } finally {
            activeReaders -= 1;
            reader.releaseLock();
          }
        }),
      )
    : undefined;
  const group = child.pid;
  activeProcessGroups.add(group);
  let timedOut = false;
  let killTimer;
  const stop = (force = false) => {
    const stopped = killProcessGroup(group, force ? "SIGKILL" : "SIGTERM");
    if (!stopped && !force) child.kill();
  };
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          stop();
          killTimer = setTimeout(() => stop(true), 5_000);
        }, timeoutMs)
      : undefined;
  const abort = () => {
    stop();
    killTimer ??= setTimeout(() => stop(true), timeoutMs === 0 ? SERVER_DRAIN_MS : 5_000);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const status = await child.exited;
    // A descendant that outlives the step keeps the pipe open; stop reading and
    // release the pipes once the drain deadline expires so Bun can exit.
    if (output) {
      let drainTimer;
      const drained = await Promise.race([
        output.then(() => true),
        new Promise((resolve) => {
          drainTimer = setTimeout(() => resolve(false), drainTimeoutMs);
        }),
      ]);
      clearTimeout(drainTimer);
      if (!drained) {
        await cancelReaders();
        await output;
      }
    }
    if (timedOut) {
      process.stderr.write(
        `✗ ${argv.join(" ")} exceeded ${Math.round(timeoutMs / 1_000)}s and was stopped\n`,
      );
      return 124;
    }
    // Turbo leaves with 0 when it is told to stop, and unfinished work never passes.
    return stopping || signal?.aborted ? status || 1 : status;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (killTimer !== undefined) clearTimeout(killTimer);
    signal?.removeEventListener("abort", abort);
    if (activeReaders > 0) {
      await cancelReaders();
      await output?.catch(() => {});
    }
    if (timeoutMs === 0 && signal?.aborted) await terminateProcessGroup(group);
    else if (timedOut || signal?.aborted) await stopProcessGroup(group);
    activeProcessGroups.delete(group);
  }
}
