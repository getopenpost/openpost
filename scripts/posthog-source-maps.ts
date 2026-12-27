import posthogRollupPlugin from "@posthog/rollup-plugin";
import { resolveConfig, runSourcemapCli } from "@posthog/plugin-utils";
import { readdir } from "node:fs/promises";
import type { Plugin, PluginOption } from "vite";

function sourceMapOptions(surface: "app" | "marketing" | "docs") {
  const enabled = process.env.POSTHOG_SOURCEMAPS_ENABLED === "1";
  if (!enabled) return;

  const personalApiKey = process.env.POSTHOG_PERSONAL_API_KEY?.trim();
  const projectId = process.env.POSTHOG_PROJECT_ID?.trim();
  if (!personalApiKey || !projectId) {
    throw new Error(
      "POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID are required when PostHog source-map upload is enabled",
    );
  }
  const releaseVersion =
    process.env.OPENPOST_RELEASE_VERSION?.trim() ||
    process.env.GITHUB_SHA?.trim() ||
    process.env.CF_PAGES_COMMIT_SHA?.trim() ||
    process.env.VITE_OPENPOST_REVISION?.trim();
  if (!releaseVersion) {
    throw new Error(
      "OPENPOST_RELEASE_VERSION, GITHUB_SHA, CF_PAGES_COMMIT_SHA, or VITE_OPENPOST_REVISION is required when PostHog source-map upload is enabled",
    );
  }

  // The UI host selects the region the symbols are uploaded to. There is no
  // silent default: uploading EU project symbols to the US host (or vice
  // versa) leaves production errors unsymbolicated with no build-time signal.
  const uiHost = process.env.POSTHOG_UI_HOST?.trim();
  if (!uiHost) {
    throw new Error("POSTHOG_UI_HOST is required when PostHog source-map upload is enabled");
  }
  return {
    personalApiKey,
    projectId,
    host: uiHost,
    logLevel: "info" as const,
    sourcemaps: {
      enabled: true,
      releaseName: `openpost-${surface}`,
      releaseVersion,
      build: process.env.GITHUB_RUN_ID?.trim(),
      deleteAfterUpload: true,
    },
  };
}

// Vite emits worker bundles and their maps as assets, which the upstream
// plugin's chunk-only writeBundle hook cannot process. Run its owned CLI on
// the final worker directory, after adapter output and before compression.
export async function uploadPostHogWorkerSourceMaps(directory: string) {
  const options = sourceMapOptions("app");
  if (!options) return;
  await runSourcemapCli(resolveConfig(options), { directory });
  const files = await readdir(directory, { recursive: true });
  const maps = files.filter((file) => file.endsWith(".map"));
  if (maps.length) {
    throw new Error(`PostHog worker source maps remain after upload: ${maps.join(", ")}`);
  }
}

export function postHogSourceMaps(surface: "app" | "marketing" | "docs") {
  const options = sourceMapOptions(surface);
  if (!options) return { enabled: false, plugins: [] as PluginOption[] };
  const plugin = posthogRollupPlugin(options);
  // The plugin deletes worker maps as unused assets. Keep them for the
  // separate worker upload after SvelteKit has assembled the app.
  const write = plugin.writeBundle;
  if (surface === "app" && write && typeof write !== "function") {
    const upload = write.handler;
    write.handler = function (output, bundle) {
      const client = Object.fromEntries(
        Object.entries(bundle).filter(
          ([name, file]) => file.type !== "asset" || !/(^|\/)workers\/.*\.m?js\.map$/.test(name),
        ),
      );
      return upload.call(this, output, client);
    };
  }
  // These adapter-static surfaces ship only browser assets. Their SSR output
  // exists for prerendering/builds, whose failures stay in the build log.
  // Filter before the upstream config hook can enable maps or writeBundle can
  // invoke the CLI. Vite 8 supplies isSsrBuild in ConfigEnv (not `ssrBuild`).
  const vitePlugin = plugin as unknown as Plugin;
  const plugins: PluginOption[] = [vitePlugin];
  if (surface === "app" || surface === "marketing") {
    // SvelteKit can set build.ssr after the initial config callback. Enforce
    // map scope after its config hook, including inherited sourcemap settings.
    // Vite 8 builds every environment in one builder, so isSsrBuild stays false
    // for the server bundle too; scope by environment name as well.
    plugins.unshift({
      name: "openpost-static-source-map-scope",
      enforce: "post",
      config(config, { isSsrBuild }) {
        if (isSsrBuild || config.build?.ssr) return { build: { sourcemap: false } };
      },
      configEnvironment(name) {
        if (name !== "client") return { build: { sourcemap: false } };
      },
    });
    vitePlugin.apply = (config, { command, isSsrBuild }) =>
      command === "build" && !isSsrBuild && !config.build?.ssr;
    vitePlugin.applyToEnvironment = (environment) => environment.name === "client";
  }
  return { enabled: true, plugins };
}
