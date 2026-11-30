import { expect, test } from "bun:test";

import { publicSiteIdentityProblems, releaseWorkflowProblems } from "./check-release-workflows.mjs";

const upload = (name) => ({ uses: "actions/upload-artifact@pinned", with: { name } });
const resolve = (prefix) => ({
  run: `bun scripts/ci-artifacts.mjs resolve --repository "$GITHUB_REPOSITORY" --run-id "$GITHUB_RUN_ID" --prefix "${prefix}"`,
});

function fixtures() {
  const ci = {
    jobs: {
      plan: { outputs: { image: "${{ steps.plan.outputs.image }}" }, steps: [] },
      build: {
        needs: "plan",
        if: "needs.plan.outputs.image == 'true'",
        steps: [
          upload("frontend-public-${{ github.sha }}-${{ github.run_attempt }}"),
          upload(
            "image-platform-digest-${{ github.sha }}-${{ matrix.arch }}-${{ github.run_attempt }}",
          ),
        ],
      },
      browser: {
        needs: ["plan", "build"],
        steps: [
          resolve("frontend-public-${GITHUB_SHA}-"),
          resolve("image-platform-digest-${GITHUB_SHA}-${arch}-"),
        ],
      },
    },
  };
  const release = {
    permissions: {},
    jobs: {
      setup: {
        permissions: { contents: "write" },
        outputs: { run: "${{ steps.ci.outputs.run }}" },
        steps: [
          {
            run: [
              'resolve() {\n  bun scripts/ci-artifacts.mjs resolve --run-id "$CI_RUN_ID" --prefix "$1"\n}',
              'frontend="$(resolve "frontend-public-${GITHUB_SHA}-")"',
              'gh release create "$GITHUB_REF_NAME" --draft',
            ].join("\n"),
          },
        ],
      },
      binaries: {
        needs: "setup",
        "runs-on": "${{ matrix.runner }}",
        strategy: { matrix: { include: [{ runner: "ubuntu-latest" }] } },
        permissions: { contents: "write" },
        steps: [{ run: 'bash scripts/release-asset-upload.sh "$ASSET"' }],
      },
      promote: {
        needs: ["setup", "binaries"],
        permissions: { contents: "write" },
        env: { RUN: "${{ needs.setup.outputs.run }}" },
        steps: [{ run: 'gh release view "$GITHUB_REF_NAME" --json databaseId' }],
      },
      "publish-release": {
        needs: ["setup", "promote"],
        permissions: { contents: "write" },
        steps: [{ run: "gh release edit --draft=false" }],
      },
      announce: {
        needs: "publish-release",
        permissions: { contents: "read" },
        steps: [{ run: 'gh release view "$GITHUB_REF_NAME" --json body' }],
      },
    },
  };
  return { ci, release };
}

test("consistent CI and release workflows pass", () => {
  expect(releaseWorkflowProblems(fixtures())).toEqual([]);
});

test("draft release access before publication requires contents write", () => {
  const workflows = fixtures();
  workflows.release.jobs.promote.permissions = { contents: "read", packages: "write" };
  delete workflows.release.jobs.binaries.permissions;
  expect(releaseWorkflowProblems(workflows)).toEqual([
    "release.yml binaries reads or writes the draft release before publication without contents: write",
    "release.yml promote reads or writes the draft release before publication without contents: write",
  ]);
});

test("resolved artifact prefixes need an upstream or main CI upload", () => {
  const workflows = fixtures();
  workflows.ci.jobs.browser.needs = ["plan"];
  workflows.release.jobs.setup.steps[0].run +=
    '\nandroid="$(resolve "android-unsigned-${GITHUB_SHA}-")"';
  expect(releaseWorkflowProblems(workflows)).toEqual([
    "ci.yml browser resolves artifact prefix frontend-public-<sha>-, which no upstream job uploads",
    "ci.yml browser resolves artifact prefix image-platform-digest-<sha>-*-, which no upstream job uploads",
    "release.yml setup resolves artifact prefix android-unsigned-<sha>-, which no upstream job uploads",
  ]);
});

test("needs outputs must be declared by a direct need", () => {
  const workflows = fixtures();
  workflows.ci.jobs.browser.if = "needs.plan.outputs.application == 'true'";
  workflows.release.jobs["publish-release"].env = { RUN: "${{ needs.binaries.outputs.digest }}" };
  expect(releaseWorkflowProblems(workflows)).toEqual([
    "ci.yml browser reads needs.plan.outputs.application, which plan does not declare",
    "release.yml publish-release reads needs.binaries.outputs.digest without needing binaries",
  ]);
});

test("a macOS runner cannot gate release publication", () => {
  const workflows = fixtures();
  workflows.release.jobs.binaries.strategy.matrix.include.push({ runner: "macos-latest" });
  expect(releaseWorkflowProblems(workflows)).toEqual([
    "release.yml binaries puts a macOS runner on the publication path",
  ]);
});

function identityWorkflows() {
  const compute = { run: 'config="$(bun scripts/public-site-artifact.mjs config)"' };
  const delivery = {
    env: {
      NODE_VERSION: "24.19.0",
      VITE_POSTHOG_PROJECT_TOKEN: "${{ vars.POSTHOG_PROJECT_TOKEN }}",
    },
    jobs: { qualify: { steps: [compute] } },
  };
  const ci = {
    jobs: {
      "public-site": {
        env: { VITE_POSTHOG_PROJECT_TOKEN: "${{ vars.POSTHOG_PROJECT_TOKEN }}" },
        steps: [{ ...compute, env: { NODE_VERSION: "24.19.0" } }],
      },
    },
  };
  return { "public-site-delivery.yml": delivery, "ci.yml": ci };
}

test("public site identity sites set the same variables", () => {
  expect(publicSiteIdentityProblems(identityWorkflows())).toEqual([]);
});

test("a public site identity site missing, adding or changing a variable fails", () => {
  const workflows = identityWorkflows();
  const site = workflows["ci.yml"].jobs["public-site"];
  delete site.env.VITE_POSTHOG_PROJECT_TOKEN;
  site.steps[0].env = { NODE_VERSION: "24.18.0", BUN_VERSION: "1.4.4" };
  expect(publicSiteIdentityProblems(workflows)).toEqual([
    "ci.yml public-site computes the public site config identity without VITE_POSTHOG_PROJECT_TOKEN, which public-site-delivery.yml qualify sets",
    "ci.yml public-site computes the public site config identity with BUN_VERSION, which public-site-delivery.yml qualify leaves unset",
    "ci.yml public-site computes the public site config identity with NODE_VERSION=24.18.0, but public-site-delivery.yml qualify uses 24.19.0",
  ]);
});

test("public site identity sites compare CI aliases as a main push resolves them", () => {
  const workflows = identityWorkflows();
  workflows["public-site-delivery.yml"].env.VITE_OPENPOST_ENVIRONMENT = "production";
  const site = workflows["ci.yml"].jobs["public-site"];
  site.env = {
    OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN:
      "${{ github.event_name == 'pull_request' && 'phc_browser_fixture' || vars.POSTHOG_PROJECT_TOKEN }}",
    VITE_OPENPOST_ENVIRONMENT: "${{ github.event_name == 'push' && 'production' || 'ci' }}",
  };
  site.steps[0].env.VITE_POSTHOG_PROJECT_TOKEN =
    "${{ env.OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN }}";
  expect(publicSiteIdentityProblems(workflows)).toEqual([]);

  site.env.OPENPOST_MARKETING_POSTHOG_PROJECT_TOKEN =
    "${{ github.event_name == 'pull_request' && 'phc_browser_fixture' || vars.POSTHOG_STAGING_TOKEN }}";
  expect(publicSiteIdentityProblems(workflows)).toEqual([
    "ci.yml public-site computes the public site config identity with VITE_POSTHOG_PROJECT_TOKEN=${{ vars.POSTHOG_STAGING_TOKEN }}, but public-site-delivery.yml qualify uses ${{ vars.POSTHOG_PROJECT_TOKEN }}",
  ]);
});

test("an empty public site identity literal resolves to its fallback", () => {
  const workflows = identityWorkflows();
  workflows["public-site-delivery.yml"].env.VITE_OPENPOST_ENVIRONMENT = "ci";
  const site = workflows["ci.yml"].jobs["public-site"];
  site.env.VITE_OPENPOST_ENVIRONMENT = "${{ github.event_name == 'push' && '' || 'ci' }}";
  expect(publicSiteIdentityProblems(workflows)).toEqual([]);

  site.env.VITE_OPENPOST_ENVIRONMENT = "${{ '' }}";
  expect(publicSiteIdentityProblems(workflows)).toEqual([
    "ci.yml public-site computes the public site config identity with VITE_OPENPOST_ENVIRONMENT=, but public-site-delivery.yml qualify uses ci",
  ]);
});

test("a literal public site identity value against a different delivery binding fails", () => {
  const workflows = identityWorkflows();
  workflows["ci.yml"].jobs["public-site"].steps[0].env.VITE_POSTHOG_PROJECT_TOKEN = "phc_changed";
  expect(publicSiteIdentityProblems(workflows)).toEqual([
    "ci.yml public-site computes the public site config identity with VITE_POSTHOG_PROJECT_TOKEN=phc_changed, but public-site-delivery.yml qualify uses ${{ vars.POSTHOG_PROJECT_TOKEN }}",
  ]);
});

test("a workflow that stops computing the public site identity fails", () => {
  const workflows = identityWorkflows();
  workflows["ci.yml"].jobs["public-site"].steps = [];
  expect(publicSiteIdentityProblems(workflows)).toEqual([
    "ci.yml never computes the public site config identity",
  ]);
});
