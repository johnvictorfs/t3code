import { makeGuideProjections } from "./reviewGuideProjections.ts";
import { compareGuideExports } from "./reviewGuideExports.ts";
import { ChildProcessSpawner } from "effect/process";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as Tracer from "effect/Tracer";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { TextGenerationError } from "@t3tools/contracts/git";
import {
  PullRequestOperationError,
  type PullRequestActivity,
  type PullRequestRef,
} from "@t3tools/contracts/pullRequest";
import type { ReviewGuideProjections } from "@t3tools/contracts/pullRequestReviewGuide";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { VcsProcessExitError, VcsProcessSpawnError } from "@t3tools/contracts/vcs";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import type {
  ProviderChangeRequestDetail,
  ProviderChangeRequestStack,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CheckoutCloner from "../vcs/CheckoutCloner.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";
import * as PullRequestReviewGuideService from "./PullRequestReviewGuideService.ts";
import { makeProjectionCache } from "./projectionCache.ts";
import { inboxState, makeProjectionSweep, startProjectionPrebuild } from "./projectionPrebuild.ts";

const projectId = ProjectId.make("project-1");
const ACME_APP: RepositoryIdentity = {
  canonicalKey: "github.com/acme/app",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "https://github.com/acme/app.git",
  },
  provider: SourceControlProviderKind.make("github"),
  displayName: "acme/app",
  owner: "acme",
  name: "app",
};

const reference: PullRequestRef = {
  projectId,
  host: "github.com",
  repository: "acme/app",
  number: 7,
};

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 });
    return result.stdout.trim();
  });

const makeRepositories = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-review-guide-" });
  const remote = `${root}/remote`;
  const workspace = `${root}/workspace`;
  yield* fs.makeDirectory(remote);
  yield* git(remote, ["init", "--quiet", "--initial-branch=main"]);
  yield* git(remote, ["config", "user.email", "test@example.com"]);
  yield* git(remote, ["config", "user.name", "Test"]);
  const commit = (path: string, message: string, contents = message) =>
    fs
      .writeFileString(`${remote}/${path}`, contents)
      .pipe(
        Effect.andThen(git(remote, ["add", path])),
        Effect.andThen(git(remote, ["commit", "--quiet", "-m", message])),
        Effect.andThen(git(remote, ["rev-parse", "HEAD"])),
      );
  yield* commit("base.txt", "base");
  yield* fs.makeDirectory(`${remote}/lib`);
  yield* commit("lib/index.ts", "library", "export const value = 1;");
  yield* git(remote, ["checkout", "--quiet", "-b", "stack-base"]);
  const lowerSha = yield* commit("lower.txt", "lower layer");
  yield* git(remote, ["checkout", "--quiet", "-b", "feature"]);
  const headSha = yield* commit(
    "feature.txt",
    "the change",
    Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n") + "\n",
  );
  yield* git(remote, ["checkout", "--quiet", "-b", "upper"]);
  const upperSha = yield* commit("upper.txt", "upper layer");
  yield* git(remote, ["checkout", "--quiet", "main"]);
  yield* commit("unrelated.txt", "main moved on");
  yield* git(root, ["clone", "--quiet", remote, workspace]);
  return { root, remote, workspace, headSha, lowerSha, upperSha };
});

const changeRequestDetail = (headSha: string) =>
  ({
    number: 7,
    title: "Add the feature",
    url: "https://github.com/acme/app/pull/7",
    author: { login: "octocat", name: null, avatarUrl: null },
    body: "Adds the feature.",
    baseBranch: "stack-base",
    headBranch: "feature",
    headSha,
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 10,
    deletions: 0,
    changedFiles: 1,
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-02T00:00:00Z",
    mergedAt: null,
    closedAt: null,
    reviewRequestLogins: [],
    reviewers: [],
    labels: [],
    checks: [],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    viewerPermissions: {
      actions: ["merge"],
      comment: true,
      resolve: true,
      verdicts: ["comment", "approve", "request-changes"],
      requestReviewers: true,
    },
  }) satisfies ProviderChangeRequestDetail;

const activity: PullRequestActivity = {
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
};

const reviewer = { login: "Reviewer", name: null, avatarUrl: null };
const reviewedActivity = (sha: string): PullRequestActivity => ({
  ...activity,
  reviewThreads: [
    {
      id: "discussion",
      path: "feature.txt",
      line: 1,
      side: "right",
      isResolved: false,
      isOutdated: false,
      comments: [
        {
          id: "1",
          author: reviewer,
          body: "Why?",
          createdAt: "2026-01-01T00:00:00Z",
          url: null,
          reviewCommit: sha,
          reviewSubmittedAt: "2026-01-01T00:00:00Z",
        },
        {
          id: "2",
          author: { ...reviewer, login: "author" },
          body: "Fixed",
          createdAt: "2026-01-02T00:00:00Z",
          url: null,
        },
      ],
    },
  ],
});

const stack = (repositories: {
  readonly headSha: string;
  readonly lowerSha: string;
  readonly upperSha: string;
}): ProviderChangeRequestStack => ({
  id: "stack",
  number: 1,
  url: "https://example.com/stack/1",
  base: "main",
  layers: [
    {
      number: 6,
      title: "Lower",
      headSha: repositories.lowerSha,
      headBranch: "stack-base",
      state: "open",
    },
    {
      number: 7,
      title: "Add the feature",
      headSha: repositories.headSha,
      headBranch: "feature",
      state: "open",
    },
    {
      number: 8,
      title: "Upper",
      headSha: repositories.upperSha.slice(0, 12),
      headBranch: "upper",
      state: "open",
    },
    { number: 9, title: "Unpushed", headSha: "f".repeat(40), headBranch: "gone", state: "open" },
  ],
});

const featureGuide = {
  stops: [
    {
      title: "Feature",
      summary: "The change.",
      attention: null,
      files: [{ path: "feature.txt" }],
      excerpts: [],
      notes: [],
      questions: [],
    },
  ],
};

const makeService = (input: {
  readonly root: string;
  readonly remote: string;
  readonly workspace: string;
  readonly headSha: string;
  readonly lowerSha: string;
  readonly upperSha: string;
  readonly generate: TextGeneration.TextGeneration["Service"]["generateReviewGuide"];
  readonly stored: Deferred.Deferred<void>;
  readonly activity?: PullRequestActivity;
  readonly detail?: Partial<ProviderChangeRequestDetail>;
  readonly reviewed?: string;
  readonly projectionProcess?: VcsProcess.VcsProcess["Service"];
  readonly identity?: RepositoryIdentity;
  readonly locator?: RepositoryIdentity["locator"];
  readonly worktreesDirectory?: string;
  readonly gitDriver?: GitVcsDriver.GitVcsDriver["Service"];
}) =>
  Effect.gen(function* () {
    const prHarness = yield* makePullRequestServiceHarness({
      projects: [
        {
          id: projectId,
          title: "App",
          workspaceRoot: input.workspace,
          defaultModelSelection: null,
          scripts: [],
          repositoryIdentity: {
            ...(input.identity ?? ACME_APP),
            locator: input.locator ?? { ...ACME_APP.locator, remoteUrl: input.remote },
          },
          createdAt: "2026-07-01T00:00:00.000Z",
          updatedAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          getViewer: () => Effect.succeed("reviewer"),
          getChangeRequest: () =>
            Effect.succeed({ ...changeRequestDetail(input.headSha), ...input.detail }),
          getChangeRequestActivity: () =>
            Effect.succeed(
              input.reviewed ? reviewedActivity(input.reviewed) : (input.activity ?? activity),
            ),
          getChangeRequestStack: () => Effect.succeed(stack(input)),
        }),
      ],
    });
    const textGeneration = TextGeneration.TextGeneration.of({
      ...TextGenerationOperations.fromRunner("Test", (request) =>
        Effect.fail(
          new TextGenerationError({
            operation: request.operation,
            detail: `Test runner does not handle ${request.operation}.`,
          }),
        ),
      ),
      generateReviewGuide: input.generate,
    });
    const baseLayer = PullRequestReviewGuideService.layer.pipe(
      Layer.provide(
        Layer.succeed(
          VcsProcess.VcsProcess,
          input.projectionProcess ?? {
            run: ({ command, operation, cwd }) =>
              Effect.fail(
                new VcsProcessSpawnError({ command, operation, cwd, cause: "missing CLI" }),
              ),
          },
        ),
      ),
      Layer.provide(
        Layer.effect(
          PullRequestReviewGuides.PullRequestReviewGuideRepository,
          Effect.gen(function* () {
            const repository = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
            return {
              get: repository.get,
              put: (key, guide) =>
                repository
                  .put(key, guide)
                  .pipe(Effect.tap(() => Deferred.succeed(input.stored, undefined))),
            } satisfies PullRequestReviewGuides.PullRequestReviewGuideRepository["Service"];
          }),
        ).pipe(Layer.provide(PullRequestReviewGuides.layer)),
      ),
      Layer.provide(prHarness.layer),
      Layer.provide(Layer.succeed(ProjectService.ProjectService, prHarness.projectService)),
      Layer.provide(ProviderRegistry.layerEmpty),
      Layer.provide(Layer.succeed(TextGeneration.TextGeneration, textGeneration)),
      Layer.provide(
        ServerSettings.layerTest({
          reviewGuidesEnabled: true,
          ...(input.worktreesDirectory === undefined
            ? {}
            : { worktreesDirectory: input.worktreesDirectory }),
        }),
      ),
      Layer.provide(ServerConfig.layerTest(input.root, { prefix: "t3-review-guide-config-" })),
    );
    const context = yield* Layer.build(
      input.gitDriver === undefined
        ? baseLayer
        : baseLayer.pipe(Layer.provide(Layer.succeed(GitVcsDriver.GitVcsDriver, input.gitDriver))),
    );
    return Context.get(context, PullRequestReviewGuideService.PullRequestReviewGuideService);
  });

const layerBase = Layer.mergeAll(
  GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-review-guide-git-" })),
    Layer.provideMerge(VcsProcess.layer),
  ),
  SqlitePersistence.layerMemory,
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

// A run forks into the service's scope, so a test learns it settled when the run's `write` span
// ends; the run records its outcome synchronously right after.
const watchRuns = Effect.gen(function* () {
  const ended = yield* Queue.unbounded<void>();
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      if (options.name !== "PullRequestReviewGuideService.write") return span;
      const end = span.end.bind(span);
      span.end = (endTime, exit) => {
        end(endTime, exit);
        Queue.offerUnsafe(ended, undefined);
      };
      return span;
    },
  });
  return {
    generate: (
      service: PullRequestReviewGuideService.PullRequestReviewGuideService["Service"],
      input: PullRequestRef,
    ) => service.generate(input).pipe(Effect.withTracer(tracer)),
    settled: (
      service: PullRequestReviewGuideService.PullRequestReviewGuideService["Service"],
      input: PullRequestRef,
    ) => Queue.take(ended).pipe(Effect.andThen(service.get(input))),
  };
});

it.layer(layerBase, { excludeTestServices: true })("PullRequestReviewGuideService", (it) => {
  it.effect("refuses to write a guide for a head that is not a commit hash", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const workspace = `${repositories.root}/single-branch`;
      yield* git(repositories.root, [
        "clone",
        "--quiet",
        "--no-local",
        "--single-branch",
        "--branch",
        "main",
        `${repositories.root}/remote`,
        workspace,
      ]);
      yield* git(workspace, ["fetch", "--quiet", "origin", "feature"]);
      const stored = yield* Deferred.make<void>();
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fetchedRefs: Array<string> = [];
      let generated = 0;
      const observedDriver: GitVcsDriver.GitVcsDriver["Service"] = {
        ...driver,
        execute: (call) =>
          Effect.gen(function* () {
            const ref = call.args.at(-1);
            if (call.args[0] === "fetch" && ref !== undefined) {
              fetchedRefs.push(ref);
            }
            return yield* driver.execute(call);
          }),
      };
      const service = yield* makeService({
        ...repositories,
        headSha: `--upload-pack=touch ${repositories.root}/injected`,
        workspace,
        stored,
        identity: {
          ...ACME_APP,
          canonicalKey: "github.com/acme/refused-head",
          displayName: "acme/refused-head",
          name: "refused-head",
        },
        gitDriver: observedDriver,
        generate: () =>
          Effect.sync(() => {
            generated += 1;
            return { stops: [] };
          }),
      });
      const guideReference = { ...reference, repository: "acme/refused-head" };
      const runs = yield* watchRuns;
      yield* runs.generate(service, guideReference);
      const result = yield* runs.settled(service, guideReference);
      assert.isFalse(yield* Deferred.isDone(stored), "a guide was written");
      assert.strictEqual(result.run?._tag, "Failed");
      const detail = result.run?._tag === "Failed" ? result.run.detail : "";
      assert.include(detail, "not a commit hash");
      // Only the host's own head ref is tried.
      assert.notInclude(detail, "refs/merge-requests/");
      assert.strictEqual(generated, 0);
      assert.isFalse(fetchedRefs.some((ref) => ref.startsWith("-")));
      const fs = yield* FileSystem.FileSystem;
      assert.isFalse(yield* fs.exists(`${repositories.root}/injected`));
    }),
  );

  it.effect("compares exported names from both revisions without installing the PR", () =>
    Effect.gen(function* () {
      const { workspace } = yield* makeRepositories;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        `${workspace}/index.ts`,
        `// café\nexport { previous, stable } from "./missing";`,
      );
      yield* fs.writeFileString(`${workspace}/gone.ts`, "export const removed = 1;");
      yield* git(workspace, ["add", "index.ts", "gone.ts"]);
      const base = yield* git(workspace, ["write-tree"]);
      yield* fs.writeFileString(
        `${workspace}/index.ts`,
        `export { stable, next as current } from "./missing";`,
      );
      yield* fs.writeFileString(`${workspace}/new.ts`, `export type { Product } from "./product";`);
      yield* git(workspace, ["add", "index.ts", "new.ts"]);
      yield* git(workspace, ["update-index", "--force-remove", "gone.ts"]);
      const head = yield* git(workspace, ["write-tree"]);
      assert.deepStrictEqual(
        yield* compareGuideExports(workspace, base, head, ["index.ts", "gone.ts", "new.ts"]),
        [
          { path: "index.ts", added: ["current"], removed: ["previous"] },
          { path: "gone.ts", added: [], removed: ["removed"] },
          { path: "new.ts", added: ["Product"], removed: [] },
        ],
      );
    }),
  );
  it.effect("shows declared type changes without comparing implementation bodies", () =>
    Effect.gen(function* () {
      const { workspace } = yield* makeRepositories;
      const fs = yield* FileSystem.FileSystem;
      const revision = (type: string, value: number) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(
            `${workspace}/api.ts`,
            `
          export function getUser(id: ${type}): User { return lookup(id); }
          export const parse = (input: ${type}): number => ${value};
          export function stable(): number { return ${value}; }
          export type Id = ${type};
        `,
          );
          yield* git(workspace, ["add", "api.ts"]);
          return yield* git(workspace, ["write-tree"]);
        });
      const base = yield* revision("number", 1);
      const head = yield* revision("string", 2);
      const signatures = (type: string) => [
        `getUser(id: ${type}): User`,
        `parse(input: ${type}): number`,
        `type Id = ${type}`,
      ];
      assert.deepStrictEqual(yield* compareGuideExports(workspace, base, head, ["api.ts"]), [
        { path: "api.ts", removed: signatures("number"), added: signatures("string") },
      ]);
    }),
  );

  it.effect("pauses on battery and resumes the selected repositories on AC power", () =>
    Effect.gen(function* () {
      const power = yield* HostPowerMonitor.make();
      const initial = yield* power.snapshot;
      yield* power.report({ ...initial, onBattery: "true" });
      const configured = yield* Deferred.make<void>();
      const resumed = yield* Deferred.make<void>();
      const worker = yield* startProjectionPrebuild(
        {
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            projectionPrebuildRepositories: [ACME_APP.canonicalKey],
          }),
          subscribeChanges: Effect.succeed(Stream.never),
        },
        { listShells: () => Deferred.succeed(resumed, undefined).pipe(Effect.as([])) },
        {
          list: () => Effect.die("unexpected list"),
          detail: () => Effect.die("unexpected detail"),
          activity: () => Effect.die("unexpected activity"),
        },
        () => Effect.die("unexpected render"),
        {
          configure: () => Deferred.succeed(configured, undefined).pipe(Effect.asVoid),
          size: () => 0,
          has: () => false,
          expired: () => false,
        },
      ).pipe(Effect.provideService(HostPowerMonitor.HostPowerMonitor, power));
      yield* Deferred.await(configured);
      assert.isTrue((yield* worker.dashboard).paused);
      assert.isFalse(yield* Deferred.isDone(resumed));
      yield* power.report({ ...initial, onBattery: "false" });
      yield* Deferred.await(resumed);
      assert.isFalse((yield* worker.dashboard).paused);
    }),
  );
  it("tracks inline reviews and counts only conversations awaiting the viewer", () => {
    assert.deepStrictEqual(inboxState(activity, "reviewer", "head"), {
      review: "unreviewed",
      unanswered: 0,
    });
    const reviewed = reviewedActivity("base");
    assert.deepStrictEqual(inboxState(reviewed, "reviewer", "head"), {
      review: "updated",
      unanswered: 1,
    });
    assert.deepStrictEqual(
      inboxState(
        {
          ...reviewed,
          reviewThreads: reviewed.reviewThreads.map((thread) => ({ ...thread, isResolved: true })),
        },
        "reviewer",
        "base",
      ),
      { review: "reviewed", unanswered: 0 },
    );
    assert.strictEqual(inboxState(reviewed, "other", "head").unanswered, 0);
  });

  it.effect("prebuilds open PRs and their viewers, skips drafts and retries failed renders", () =>
    Effect.gen(function* () {
      const renders: string[] = [];
      const reads: number[] = [];
      let updatedAt = "2026-01-01T00:00:00Z";
      const sweep = makeProjectionSweep(
        {
          activity: () => Effect.succeed(activity),
          list: (input) => {
            assert.strictEqual(input.projectId, projectId);
            assert.deepStrictEqual(input.filters, { draft: "hide" });
            const entry = {
              ...reference,
              host: "github.com",
              projectTitle: "App",
              provider: SourceControlProviderKind.make("github"),
              title: "Change",
              url: "https://github.com/acme/app/pull/7",
              author: null,
              headBranch: "feature",
              baseBranch: "main",
              state: "open",
              isDraft: false,
              mergeability: "unknown",
              additions: 0,
              deletions: 0,
              createdAt: updatedAt,
              updatedAt,
              viewerReviewRequested: false,
              labels: [],
            } as const;
            const nextCursors: Record<string, string> = { host: "next" };
            return Effect.succeed({
              viewers: {},
              providers: [],
              errors: [],
              truncated: true,
              nextCursors,
              entries: input.cursors
                ? [{ ...entry, viewerReviewRequested: true }]
                : [
                    { ...entry, number: 1, isDraft: true },
                    { ...entry, number: 2, state: "closed" as const },
                    { ...entry, number: 3, updatedAt: "2026-01-03T00:00:00Z" },
                    { ...entry, number: 4, updatedAt: "2026-01-04T00:00:00Z" },
                  ],
            });
          },
          detail: ({ number }) => {
            reads.push(number);
            return Effect.succeed({
              ...changeRequestDetail(updatedAt),
              capabilities: fakePullRequestProvider("github", {}).capabilities,
              ...reference,
              provider: SourceControlProviderKind.make("github"),
              workspaceRoot: "repo",
              projectTitle: "App",
              state: "open" as const,
              isDraft: number !== 7,
            });
          },
        },
        ({ viewerId, headSha }) => {
          renders.push(`${headSha}:${viewerId ?? "overview"}`);
          if (renders.length === 1) {
            return Effect.succeed({ status: "timeout", images: [] });
          }
          if (renders.length === 3) {
            return Effect.fail(
              new PullRequestOperationError({
                operation: "projections",
                detail: "Viewer timed out",
              }),
            );
          }
          return Effect.succeed({
            status: "complete",
            images: [],
            viewers: [{ id: "api", title: "API" }],
          });
        },
      );
      yield* sweep([projectId]);
      assert.strictEqual(sweep.snapshot().jobs[0]?.error, "timeout");
      yield* sweep([projectId]);
      assert.strictEqual(sweep.snapshot().jobs[0]?.error, "Viewer timed out");
      yield* sweep([projectId]);
      assert.strictEqual(sweep.snapshot().jobs[0]?.state, "cached");
      yield* sweep([projectId]);
      assert.deepStrictEqual(reads, [7, 4, 3, 7, 4, 3, 7, 4, 3, 4, 3]);
      assert.deepStrictEqual(renders, [
        `${updatedAt}:overview`,
        `${updatedAt}:overview`,
        `${updatedAt}:api`,
        `${updatedAt}:overview`,
        `${updatedAt}:api`,
      ]);
      updatedAt = "2026-01-02T00:00:00Z";
      yield* sweep([projectId]);
      assert.deepStrictEqual(renders.slice(5), [`${updatedAt}:overview`, `${updatedAt}:api`]);
    }),
  );

  it.effect("shares renders, reads them after restart and retries incomplete comparisons", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const cache = yield* makeProjectionCache(root);
      const calls = yield* Ref.make(0);
      const render = Ref.updateAndGet(calls, (n) => n + 1).pipe(
        Effect.map((n) => ({ status: "complete" as const, images: [], html: `page ${n}` })),
      );
      const results = yield* Effect.all([cache("a", render), cache("a", render)], {
        concurrency: 2,
      });
      assert.deepStrictEqual(
        results.map((result) => result.html),
        ["page 1", "page 1"],
      );
      const restarted = yield* makeProjectionCache(root);
      yield* restarted.configure(24, 128);
      assert.isAbove(restarted.size(), 0);
      assert.strictEqual((yield* restarted("a", render)).html, "page 1");
      yield* restarted("b", Effect.succeed({ status: "timeout", images: [] }));
      assert.strictEqual((yield* restarted("b", render)).html, "page 2");
    }),
  );

  it.effect("skips discovery until the merge base changes for the same PR head", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const calls = yield* Ref.make(0);
      const service = yield* makeService({
        ...repositories,
        reviewed: repositories.lowerSha,
        stored: yield* Deferred.make<void>(),
        generate: () => Effect.die("unexpected AI guide"),
        projectionProcess: {
          run: ({ command }) =>
            Ref.update(calls, (n) => n + Number(command === "projections")).pipe(
              Effect.as({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: '{"candidates":[]}',
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              }),
            ),
        },
      });
      const compare = service.projections(
        { ...reference, headSha: repositories.headSha, baseBranch: "stack-base" },
        () => Effect.void,
      );
      assert.strictEqual((yield* compare).status, "complete");
      assert.strictEqual((yield* compare).status, "complete");
      assert.strictEqual(yield* Ref.get(calls), 1);
      yield* git(repositories.workspace, ["fetch", "origin", "main"]);
      const trackedBase = yield* git(repositories.workspace, [
        "rev-parse",
        "refs/remotes/origin/stack-base",
      ]);
      const fetchHead = yield* git(repositories.workspace, ["rev-parse", "FETCH_HEAD"]);
      yield* git(repositories.remote, ["branch", "-f", "stack-base", "main~1"]);
      const fs = yield* FileSystem.FileSystem;
      const lock = `${repositories.workspace}/.git/refs/remotes/origin/stack-base.lock`;
      yield* fs.writeFileString(lock, "");
      assert.strictEqual((yield* compare).status, "complete");
      yield* fs.remove(lock);
      assert.strictEqual(
        yield* git(repositories.workspace, ["rev-parse", "refs/remotes/origin/stack-base"]),
        trackedBase,
      );
      assert.strictEqual(
        yield* git(repositories.workspace, ["rev-parse", "FETCH_HEAD"]),
        fetchHead,
      );
      assert.strictEqual(yield* Ref.get(calls), 2);
      const since = (sinceReview: string) =>
        service.projections(
          { ...reference, headSha: repositories.headSha, baseBranch: "stack-base", sinceReview },
          () => Effect.void,
        );
      assert.deepStrictEqual((yield* since(repositories.lowerSha)).files, ["feature.txt"]);
      assert.strictEqual(yield* Ref.get(calls), 2);
      assert.strictEqual(
        (yield* Effect.flip(since(repositories.upperSha)))._tag,
        "PullRequestOperationError",
      );
    }),
  );

  it.effect(
    "prepares both API revisions with T3's compiler and compares only changed packages",
    () =>
      Effect.gen(function* () {
        const { root, workspace, lowerSha, headSha, upperSha } = yield* makeRepositories;
        const fs = yield* FileSystem.FileSystem;
        const vcs = yield* VcsProcess.VcsProcess;
        const revisions: string[] = [];
        yield* fs.makeDirectory(`${workspace}/lib/node_modules/typescript`, { recursive: true });
        yield* fs.writeFileString(`${workspace}/lib/node_modules/typescript/old`, "");
        yield* fs.writeFileString(`${workspace}/lib/node_modules/local.d.ts`, "");
        const compare = yield* makeGuideProjections().pipe(
          Effect.provideService(CheckoutCloner.CheckoutCloner, (source, target) =>
            fs.copy(source, target).pipe(Effect.orDie),
          ),
          Effect.provideService(VcsProcess.VcsProcess, {
            run: (input) => {
              if (input.command === "git") {
                return vcs.run(input);
              }
              const { args, cwd } = input;
              if (args[0] === "--version") {
                return vcs.run({ ...input, command: "git" });
              }
              assert.notInclude(args, "--trust");
              const response = (value: unknown) => ({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: JSON.stringify(value),
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
              if (args[0] === "explore") {
                return Effect.succeed(
                  response({
                    candidates: [
                      {
                        id: "api",
                        title: "API",
                        extractor: "typescript-public-api",
                        basis: { packages: [{ project: "lib" }, { project: "other" }] },
                        definition: {
                          inputs: {
                            entrypoints: [{ ".": "lib/index.ts" }, { ".": "other/index.ts" }],
                            tsconfigs: ["lib/tsconfig.json", "other/tsconfig.json"],
                          },
                        },
                        requiresTrust: false,
                        needs: [{ kind: "install" }],
                      },
                    ],
                  }),
                );
              }
              if (args[0] === "show") {
                return Effect.gen(function* () {
                  assert.isTrue(yield* fs.exists(`${cwd}/lib/node_modules/local.d.ts`));
                  assert.isFalse(yield* fs.exists(`${cwd}/lib/node_modules/typescript/old`));
                  assert.isTrue(
                    yield* fs.exists(`${cwd}/node_modules/typescript/lib/typescript.js`),
                  );
                  const definition = yield* fs.readFileString(
                    `${cwd}/.projections/t3-api/projection.json`,
                  );
                  assert.include(definition, "lib/index.ts");
                  assert.notInclude(definition, "other/index.ts");
                  yield* fs.writeFileString(args[args.indexOf("--output") + 1]!, "test extraction");
                  revisions.push(
                    (yield* vcs.run({
                      ...input,
                      command: "git",
                      args: ["rev-parse", "HEAD"],
                    })).stdout.trim(),
                  );
                  return response({});
                }).pipe(Effect.orDie);
              }
              assert.include(args, "--before-extraction");
              assert.include(args, "--after-extraction");
              const side = { extraction: { entities: [], relationships: [] } };
              const json = response({ before: side, after: side, comparison: { changes: [] } });
              return fs
                .writeFileString(args[args.indexOf("--output") + 1]!, json.stdout)
                .pipe(Effect.orDie, Effect.as(response({})));
            },
          }),
        );
        const run = (
          head: string,
          cache: Effect.Success<ReturnType<typeof makeProjectionCache>>,
          projectKey = "demo",
        ) =>
          compare(workspace, lowerSha, head, ["lib/index.ts"], undefined, undefined, {
            cache,
            projectKey,
          });
        const result = yield* run(headSha, yield* makeProjectionCache(root));
        assert.sameMembers(revisions, [lowerSha, headSha]);
        assert.strictEqual(result.status, "complete");
        const restarted = yield* makeProjectionCache(root);
        yield* run(upperSha, restarted);
        assert.deepStrictEqual(revisions.slice(2), [upperSha]);
        yield* run(upperSha, restarted, "other");
        assert.sameMembers(revisions.slice(3), [lowerSha, upperSha]);
        yield* fs.writeFileString(`${workspace}/lib/node_modules/.yarn-state.yml`, "new install");
        yield* run(upperSha, restarted);
        assert.sameMembers(revisions.slice(5), [lowerSha, upperSha]);
        assert.isFalse(yield* fs.exists(`${workspace}/node_modules`));
      }),
  );

  it.effect("logs compiler failure context without logging paths or compiler output", () =>
    Effect.gen(function* () {
      const { workspace, lowerSha, headSha } = yield* makeRepositories;
      const vcs = yield* VcsProcess.VcsProcess;
      const logs: unknown[] = [];
      const compare = yield* makeGuideProjections().pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: (input) => {
            if (input.command === "git") {
              return vcs.run(input);
            }
            if (input.args[0] === "explore") {
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: JSON.stringify({
                  candidates: [
                    {
                      id: "api",
                      title: "API",
                      extractor: "typescript-public-api",
                      basis: {},
                      definition: { inputs: { tsconfig: "tsconfig.json" } },
                      requiresTrust: false,
                    },
                  ],
                }),
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (input.args.at(-1)?.endsWith("after.json")) {
              return Effect.never;
            }
            const stderr =
              "TypeScript reported 3 errors. First: /private/example.ts:1 TS2307: Cannot find module 'private-module'. TS2307: duplicate";
            input.classifyFailure?.(stderr);
            return Effect.fail(
              VcsProcessExitError.fromProcessExit(
                { operation: input.operation, command: input.command, cwd: input.cwd },
                { exitCode: 1, stderr, stderrTruncated: false },
                "command-failed",
              ),
            );
          },
        }),
      );
      const result = yield* compare(workspace, lowerSha, headSha, ["api.ts"]).pipe(
        Effect.provide(
          Logger.layer([Logger.make(({ message }) => logs.push(message))], {
            mergeWithExisting: false,
          }),
        ),
      );
      assert.strictEqual(result.status, "failed");
      const output = JSON.stringify(logs);
      for (const part of [
        "before",
        lowerSha.slice(0, 12),
        "TS2307",
        "missing-module",
        "exitCode",
      ]) {
        assert.include(output, part);
      }
      assert.notInclude(output, "private");
      assert.notInclude(output, workspace);
    }),
  );

  // Requires the optional Projections CLI and a browser for PNG export.
  it.effect.skipIf(process.env.T3_TEST_PROJECTIONS !== "1")(
    "renders Terraform without a plan and follows workspace consumers on source-only changes",
    () =>
      Effect.gen(function* () {
        const { workspace } = yield* makeRepositories;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          `${workspace}/package.json`,
          JSON.stringify({ name: "repo", private: true, workspaces: ["packages/*"] }),
        );
        for (const [name, dependencies] of [
          ["core", {}],
          ["api", { core: "*" }],
          ["portal", { api: "*" }],
        ] as const) {
          yield* fs.makeDirectory(`${workspace}/packages/${name}`, { recursive: true });
          yield* fs.writeFileString(
            `${workspace}/packages/${name}/package.json`,
            JSON.stringify({ name, version: "1.0.0", dependencies }),
          );
        }
        const files = ["packages/core/index.js", "main.tf"];
        const revision = (value: string) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(
              `${workspace}/packages/core/index.js`,
              `export const value = "${value}";`,
            );
            yield* fs.writeFileString(
              `${workspace}/main.tf`,
              `resource "example_service" "${value}" {}\n`,
            );
            yield* git(workspace, ["add", "."]);
            yield* git(workspace, [
              "-c",
              "user.name=Test",
              "-c",
              "user.email=test@example.com",
              "commit",
              "-qm",
              value,
            ]);
            return yield* git(workspace, ["rev-parse", "HEAD"]);
          });
        const base = yield* revision("old");
        const head = yield* revision("new");
        const compare = yield* makeGuideProjections();
        const result: ReviewGuideProjections = yield* compare(workspace, base, head, files);
        assert.deepStrictEqual(result.impact, [
          { workspace: "core", direct: ["api"], indirect: ["portal"] },
        ]);
        assert.strictEqual(result.images[0]?.projection, "t3-terraform");
        assert.strictEqual(result.status, "complete");
      }),
  );
  it.effect.skipIf(process.env.T3_TEST_PROJECTIONS !== "1")(
    "infers tool types from a container augmentation and an unlinked workspace",
    () =>
      Effect.gen(function* () {
        const { workspace } = yield* makeRepositories;
        const fs = yield* FileSystem.FileSystem;
        const app = "apps/demo";
        const file = `${app}/src/tool.ts`;
        for (const dir of ["node_modules/@acme", "packages/model", `${app}/src`]) {
          yield* fs.makeDirectory(`${workspace}/${dir}`, { recursive: true });
        }
        yield* fs.writeFileString(
          `${workspace}/packages/model/package.json`,
          JSON.stringify({
            name: "@acme/model",
            types: "./index.ts",
          }),
        );
        yield* fs.writeFileString(
          `${workspace}/packages/model/index.ts`,
          "export interface Cradle {}",
        );
        yield* fs.writeFileString(
          `${workspace}/${app}/tsconfig.json`,
          '{"compilerOptions":{"module":"NodeNext","strict":true}}',
        );
        const revision = (type: string) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(
              `${workspace}/${app}/src/container.ts`,
              `import "@acme/model"; declare module "@acme/model" { interface Cradle { value: ${type} } }`,
            );
            yield* fs.writeFileString(
              `${workspace}/${file}`,
              `import type { Cradle } from "@acme/model"; export const tool = (input: Cradle) => input.value; // ${type}`,
            );
            yield* git(workspace, ["add", "apps", "packages"]);
            yield* git(workspace, [
              "-c",
              "user.name=Test",
              "-c",
              "user.email=test@example.com",
              "commit",
              "-qm",
              type,
            ]);
            return yield* git(workspace, ["rev-parse", "HEAD"]);
          });
        const base = yield* revision("number");
        const head = yield* revision("string");
        const compare = yield* makeGuideProjections().pipe(
          Effect.provideService(CheckoutCloner.CheckoutCloner, (source, target) =>
            fs.copy(source, target).pipe(Effect.orDie),
          ),
        );
        const result: ReviewGuideProjections = yield* compare(workspace, base, head, [file]);
        const changes = result.images.flatMap((image) => image.changes ?? []);
        assert.isUndefined(result.typescriptApiUnavailable);
        const tool = changes.find((change) => change.label.includes("tool"));
        assert.include(tool?.previous, "number");
        assert.include(tool?.label, "string");
        assert.isFalse(yield* fs.exists(`${workspace}/node_modules/@acme/model`));
      }),
  );
  it.effect.skipIf(process.env.T3_TEST_PROJECTIONS !== "1")(
    "resolves imported return types for app files outside detected packages",
    () =>
      Effect.gen(function* () {
        const { workspace } = yield* makeRepositories;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.makeDirectory(`${workspace}/apps/demo/src`, { recursive: true });
        yield* fs.writeFileString(
          `${workspace}/apps/demo/tsconfig.json`,
          JSON.stringify({ files: [], references: [{ path: "./tsconfig.app.json" }] }),
        );
        yield* fs.writeFileString(
          `${workspace}/apps/demo/tsconfig.app.json`,
          JSON.stringify({
            compilerOptions: {
              strict: true,
              target: "ES2022",
              module: "NodeNext",
              rootDir: "./server",
              paths: { "@model": ["./src/model.ts"] },
            },
            references: [{ path: "../unrelated" }],
          }),
        );
        yield* fs.writeFileString(
          `${workspace}/apps/demo/package.json`,
          JSON.stringify({ name: "demo", private: true }),
        );
        const revision = (type: string) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(
              `${workspace}/apps/demo/src/model.ts`,
              `export interface Model { value: ${type} }`,
            );
            yield* fs.writeFileString(
              `${workspace}/apps/demo/src/read.ts`,
              `import type { Model } from "@model"; export function read(input: Model) { return input.value; } // ${type}`,
            );
            yield* git(workspace, ["add", "apps"]);
            yield* git(workspace, [
              "-c",
              "user.name=Test",
              "-c",
              "user.email=test@example.com",
              "commit",
              "-qm",
              type,
            ]);
            return yield* git(workspace, ["rev-parse", "HEAD"]);
          });
        const base = yield* revision("number");
        yield* fs.writeFileString(
          `${workspace}/apps/demo/src/broken.ts`,
          `import { missing } from "uninstalled"; export const unresolved = missing();`,
        );
        yield* fs.writeFileString(`${workspace}/apps/demo/src/new.ts`, `export const added = 1;`);
        const head = yield* revision("string");
        const cache = yield* makeProjectionCache(yield* fs.makeTempDirectoryScoped());
        const vcs = yield* VcsProcess.VcsProcess;
        let extractions = 0;
        const render = yield* makeGuideProjections().pipe(
          Effect.provideService(VcsProcess.VcsProcess, {
            run: (input) => {
              if (input.operation === "ReviewGuideTypeScript.show") {
                extractions++;
              }
              return vcs.run(input);
            },
          }),
        );
        const compare = (
          cwd: string,
          base: string,
          head: string,
          files: readonly string[],
          viewerId?: string,
        ) => render(cwd, base, head, files, viewerId, undefined, { cache, projectKey: "demo" });
        const files = ["apps/demo/src/read.ts", "apps/demo/src/model.ts", "apps/demo/src/new.ts"];
        const result: ReviewGuideProjections = yield* compare(workspace, base, head, files);
        assert.isUndefined(result.typescriptApiUnavailable);
        assert.sameMembers(
          result.images.flatMap((image) => image.paths),
          files,
        );
        const signature = result.images
          .flatMap((image) => image.changes ?? [])
          .find((change) => change.label.includes("read("));
        assert.include(signature?.previous, "number");
        assert.include(signature?.label, "string");
        assert.isNotEmpty(signature?.compatibility?.reason);
        const focused = yield* render(
          workspace,
          base,
          head,
          files,
          undefined,
          undefined,
          { cache, projectKey: "demo" },
          { projection: "t3-changed-api", entity: signature!.id },
        );
        assert.strictEqual(focused.images.length, 1);
        const viewer: ReviewGuideProjections = yield* compare(
          workspace,
          base,
          head,
          files,
          "t3-changed-api",
        );
        assert.isNotEmpty(viewer.html);
        assert.strictEqual(extractions, 2);
        const broken: ReviewGuideProjections = yield* compare(workspace, base, head, [
          ...files,
          "apps/demo/src/broken.ts",
        ]);
        assert.isTrue(broken.typescriptApiUnavailable);
        assert.strictEqual(broken.status, "failed");
        const added: ReviewGuideProjections = yield* compare(workspace, base, head, [
          "apps/demo/src/new.ts",
        ]);
        assert.strictEqual(added.status, "complete");
        assert.include(added.images[0]?.changes?.[0]?.label, "added");
        const removed: ReviewGuideProjections = yield* compare(workspace, head, base, [
          "apps/demo/src/new.ts",
        ]);
        assert.strictEqual(removed.images[0]?.changes?.[0]?.status, "removed");
        assert.strictEqual(removed.images[0]?.changes?.[0]?.compatibility?.level, "breaking");
        assert.isAbove(removed.images[0]?.compatibility?.breaking ?? 0, 0);
      }),
  );

  it.effect("uses declared signatures when the TypeScript extractor requires an install", () =>
    Effect.gen(function* () {
      const compare = yield* makeGuideProjections().pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: ({ command, args }) => {
            if (command === "projections") {
              assert.strictEqual(args[0], "explore");
            }
            const stdout =
              command === "git"
                ? "base:api.ts missing\nabc123 blob 23\nexport type Id = string\n"
                : JSON.stringify({
                    candidates: [
                      {
                        id: "api",
                        title: "API",
                        extractor: "typescript-public-api",
                        basis: {},
                        requiresTrust: false,
                        needs: [{ kind: "install" }],
                      },
                    ],
                  });
            return Effect.succeed({
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdout,
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            });
          },
        }),
      );
      assert.deepStrictEqual<ReviewGuideProjections>(
        yield* compare("checkout", "base", "head", ["api.ts"]),
        {
          status: "complete",
          typescriptApiUnavailable: true,
          images: [],
          exports: [{ path: "api.ts", added: ["type Id = string"], removed: [] }],
        },
      );
    }),
  );

  it.effect("reports the invalid projection field without its contents", () =>
    Effect.gen(function* () {
      const logs: unknown[] = [];
      const compare = yield* makeGuideProjections().pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: () =>
            Effect.succeed({
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdout: JSON.stringify({ candidates: [{ id: ["private-source"] }] }),
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            }),
        }),
      );
      const result = yield* compare("checkout", "base", "head", ["schema.prisma"]).pipe(
        Effect.provide(
          Logger.layer([Logger.make(({ message }) => logs.push(message))], {
            mergeWithExisting: false,
          }),
        ),
      );
      assert.strictEqual(result.status, "failed");
      const output = JSON.stringify(logs);
      assert.include(output, "candidates.0.id");
      assert.notInclude(output, "private-source");
    }),
  );

  it.effect("renders all matching file projections without trusting the checkout", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const schema = {
        id: "schema",
        title: "Database",
        extractor: "prisma-schema",
        basis: { file: "schema.prisma" },
        requiresTrust: false,
      };
      const candidates = [
        { ...schema, id: "unsafe", requiresTrust: true },
        { ...schema, id: "other", basis: { file: "elsewhere.prisma" } },
        schema,
        ...["a", "b", "c"].map((id) => ({
          ...schema,
          id,
          title: id,
          basis: { file: `${id}.prisma` },
        })),
      ];
      const response = (value: unknown) => ({
        exitCode: ChildProcessSpawner.ExitCode(0),
        stdout: JSON.stringify(value),
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
      const compare = yield* makeGuideProjections().pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: ({ command, args }) => {
            assert.notInclude(args, "--trust");
            if (command === "git") {
              return Effect.succeed(response(null));
            }
            if (args[0] === "explore") {
              return Effect.succeed(response({ candidates }));
            }
            assert.deepStrictEqual(args.slice(0, 3), ["compare", "base..head", "-p"]);
            assert.include(["schema", "a", "b", "c"], args[3]);
            if (args.includes("--html")) {
              assert.notInclude(args, "--png");
              return fs
                .writeFileString(args[args.indexOf("--html") + 1]!, "<html>Comparison</html>")
                .pipe(Effect.orDie, Effect.as(response({})));
            }
            const file = args[args.indexOf("--png") + 1]!;
            return fs.writeFile(file, Buffer.from(png, "base64")).pipe(
              Effect.orDie,
              Effect.as(
                response({
                  before: {
                    extraction: {
                      entities: [{ id: "table:2", label: "customers" }],
                      relationships: [],
                    },
                  },
                  after: {
                    extraction: {
                      entities: [
                        { id: "table:1", label: "products" },
                        { id: "table:2", label: "users" },
                      ],
                      relationships: [],
                    },
                  },
                  comparison: {
                    changes: [
                      { collection: "entities", status: "added", before: [], after: ["table:1"] },
                      { status: "modified", before: ["table:2"], after: ["table:2"] },
                    ],
                  },
                }),
              ),
            );
          },
        }),
      );
      const files = ["schema.prisma", "a.prisma", "b.prisma", "c.prisma"];
      assert.deepStrictEqual(yield* compare("checkout", "base", "head", files, "schema"), {
        status: "complete",
        images: [],
        html: "<html>Comparison</html>",
      });
      assert.strictEqual(
        (yield* compare("checkout", "base", "head", files, "unsafe")).status,
        "failed",
      );
      assert.deepStrictEqual(yield* compare("checkout", "base", "head", files), {
        status: "complete",
        viewers: candidates.slice(2).map(({ id, title }) => ({ id, title })),
        images: files.map((path) => ({
          projection: path.replace(".prisma", ""),
          title: path === "schema.prisma" ? "Database" : path.replace(".prisma", ""),
          paths: [path],
          png,
          width: 1,
          height: 1,
          changes: [
            { id: "table:1", entity: true, status: "added" as const, label: "products" },
            {
              id: "table:2",
              entity: true,
              status: "modified" as const,
              previous: "customers",
              label: "users",
            },
          ],
        })),
      });
    }),
  );

  it.effect("trusts only file-only definitions pinned by refs/t3/projections", () =>
    Effect.gen(function* () {
      const sha = "a".repeat(40);
      const builtIn = {
        title: "Database",
        extractor: "prisma-schema",
        basis: { file: "db/schema.prisma" },
        requiresTrust: false,
      };
      const side = { extraction: { entities: [], relationships: [] } };
      const response = (stdout: string) => ({
        exitCode: ChildProcessSpawner.ExitCode(0),
        stdout,
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
      const runs: Array<{ args: ReadonlyArray<string>; env: NodeJS.ProcessEnv | undefined }> = [];
      const compare = yield* makeGuideProjections().pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: ({ command, args, env }) => {
            if (command === "git" && args[0] === "rev-parse") {
              return Effect.succeed(response(`${sha}\n`));
            }
            if (command === "git" && args[0] === "ls-tree") {
              return Effect.succeed(
                response(".github/projections/local\n.github/projections/toolchain\n"),
              );
            }
            if (command === "git") {
              const id =
                args[1] === `${sha}:.github/projections/local/projection.json`
                  ? "local"
                  : "toolchain";
              return Effect.succeed(
                response(
                  JSON.stringify({
                    id,
                    title: id,
                    extractor: {
                      command: ["node", "extract.mjs"],
                      ...(id === "local" ? { access: "files" } : {}),
                    },
                    relevance: ["db/**"],
                  }),
                ),
              );
            }
            if (args[0] === "explore") {
              return Effect.succeed(
                response(
                  JSON.stringify({
                    candidates: [
                      { ...builtIn, id: "local" },
                      { ...builtIn, id: "schema" },
                    ],
                  }),
                ),
              );
            }
            runs.push({ args, env });
            return Effect.succeed(
              response(JSON.stringify({ before: side, after: side, comparison: { changes: [] } })),
            );
          },
        }),
      );
      const result = yield* compare("checkout", "base", "head", ["db/schema.prisma"]);
      assert.strictEqual(result.status, "complete");
      assert.deepStrictEqual(
        runs.map(({ args }) => args[3]),
        ["local", "schema"],
      );
      const [local, schema] = runs;
      assert.deepStrictEqual(local?.args.slice(0, 8), [
        "compare",
        "base..head",
        "-p",
        "local",
        "--definition-revision",
        sha,
        "--trust",
        "--json",
      ]);
      assert.match(local?.env?.PROJECTIONS_TYPESCRIPT ?? "", /typescript$/);
      assert.notInclude(schema?.args ?? [], "--trust");
      assert.notInclude(schema?.args ?? [], sha);
      assert.isUndefined(schema?.env);
    }),
  );

  it.effect.each(["rewritten", "configured"] as const)(
    "measures only the PR change through the renamed remote matched by its %s URL",
    (locatorUrl) =>
      Effect.gen(function* () {
        const repositories = yield* makeRepositories;
        const fork = `${repositories.root}/fork`;
        yield* git(repositories.root, ["clone", "--quiet", repositories.remote, fork]);
        yield* git(fork, ["branch", "stack-base", "main~1"]);
        // The cached identity still names origin, which now belongs to the stale fork.
        yield* git(repositories.workspace, ["remote", "rename", "origin", "upstream"]);
        yield* git(repositories.workspace, ["remote", "add", "origin", fork]);
        yield* git(repositories.workspace, [
          "config",
          `url.${repositories.remote}.insteadOf`,
          "review-upstream:",
        ]);
        yield* git(repositories.workspace, ["remote", "set-url", "upstream", "review-upstream:"]);
        const changed = yield* Deferred.make<string>();
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const stored = yield* Deferred.make<void>();
        const service = yield* makeService({
          ...repositories,
          ...(locatorUrl === "configured"
            ? { locator: { ...ACME_APP.locator, remoteUrl: "review-upstream:" } }
            : {}),
          stored,
          generate: (input) =>
            git(input.cwd, ["diff", "--name-only", `${input.baseCommit}...HEAD`]).pipe(
              Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
              Effect.orDie,
              Effect.flatMap((names) => Deferred.succeed(changed, names)),
              Effect.as(featureGuide),
            ),
        });
        const updates: string[] = [];
        const projections = yield* service.projections(
          {
            ...reference,
            headSha: repositories.headSha,
            baseBranch: "stack-base",
          },
          (snapshot) =>
            Effect.sync(() => {
              updates.push(`${snapshot.progress?.stage}:${snapshot.files?.join(",") ?? ""}`);
            }),
        );
        assert.deepStrictEqual(updates, ["checkout:", "discover:feature.txt"]);
        assert.deepStrictEqual(projections, {
          status: "unavailable",
          images: [],
          files: ["feature.txt"],
        });
        assert.isFalse(yield* Deferred.isDone(changed));
        assert.isFalse(yield* Deferred.isDone(stored));
        yield* service.generate(reference);
        assert.strictEqual(yield* Deferred.await(changed), "feature.txt");
        yield* Deferred.await(stored);
        const result = yield* service.get(reference);
        assert.strictEqual(result.guide?.headSha, repositories.headSha);
        assert.deepStrictEqual(result.guide?.stops[0]?.files, [{ path: "feature.txt" }]);
        assert.isUndefined(result.guide?.projections);
      }),
  );

  it.effect("checks the head out under the configured worktree location", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // Not created yet: the run makes it, as a thread worktree would.
      const worktreesDirectory = path.join(repositories.root, "external-drive", "worktrees");
      const checkout = yield* Deferred.make<string>();
      const stored = yield* Deferred.make<void>();
      const service = yield* makeService({
        ...repositories,
        stored,
        worktreesDirectory,
        generate: (input) => Deferred.succeed(checkout, input.cwd).pipe(Effect.as(featureGuide)),
      });
      yield* service.generate(reference);
      const cwd = yield* Deferred.await(checkout);
      yield* Deferred.await(stored);
      assert.isTrue(
        cwd.startsWith(path.join(worktreesDirectory, "review-guide-")),
        `checkout ${cwd} is outside ${worktreesDirectory}`,
      );
      assert.deepStrictEqual(yield* fs.readDirectory(worktreesDirectory), []);
    }),
  );

  it.effect("does not save a provider refusal as a tour of unplaced files", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const stored = yield* Deferred.make<void>();
      const service = yield* makeService({
        ...repositories,
        stored,
        generate: () =>
          Effect.succeed({
            stops: [
              {
                title: "Tour not built",
                summary: "Git access was denied",
                attention: null,
                files: [],
                excerpts: [],
                notes: [],
                questions: [],
              },
            ],
          }),
      });
      const runs = yield* watchRuns;
      yield* runs.generate(service, reference);
      const result = yield* runs.settled(service, reference);
      assert.strictEqual(result.run?._tag, "Failed");
      assert.isFalse(yield* Deferred.isDone(stored));
    }),
  );

  it.effect("keeps excerpts despite the checkout's diff driver and a failing hook", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        `${repositories.workspace}/.git/info/attributes`,
        "feature.txt diff=blank\n",
      );
      yield* git(repositories.workspace, ["config", "diff.blank.textconv", "true"]);
      const hook = `${repositories.workspace}/.git/hooks/post-checkout`;
      yield* fs.writeFileString(hook, "#!/bin/sh\nexit 1\n");
      yield* fs.chmod(hook, 0o755);
      const stored = yield* Deferred.make<void>();
      const service = yield* makeService({
        ...repositories,
        stored,
        generate: (input) =>
          fs.readFileString(input.diffPath).pipe(
            Effect.orDie,
            Effect.map((evidence) => {
              assert.include(evidence, "diff --git a/feature.txt b/feature.txt");
              assert.include(evidence, "+line 10");
              assert.notInclude(evidence, "lower.txt");
              return {
                stops: [
                  {
                    title: "The feature",
                    flow: [
                      { from: "Input", action: "updates", to: "Feature", path: "feature.txt" },
                      { from: "Input", action: "updates", to: "Unrelated", path: "unrelated.txt" },
                    ],
                    summary: "The change.",
                    attention: null,
                    excerpts: [
                      { path: "feature.txt", side: "new" as const, start: 1, end: 3, caption: "" },
                    ],
                    files: [],
                    notes: [],
                    questions: [],
                  },
                ],
              };
            }),
          ),
      });
      const runs = yield* watchRuns;
      yield* runs.generate(service, reference);
      const result = yield* runs.settled(service, reference);
      assert.notStrictEqual(result.run?._tag, "Failed", JSON.stringify(result.run));
      assert.deepStrictEqual(result.guide?.stops[0]?.flow, [
        { from: "Input", action: "updates", to: "Feature", path: "feature.txt" },
      ]);
      assert.deepStrictEqual(result.guide?.stops[0]?.excerpts, [
        { path: "feature.txt", side: "new", start: 1, end: 3, caption: "" },
      ]);
    }),
  );

  it.effect("writes a guide for a pull request on a fork whose canonical key is its upstream", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const parent = `${repositories.root}/parent`;
      yield* git(repositories.root, ["clone", "--quiet", "--bare", repositories.remote, parent]);
      yield* git(repositories.workspace, ["remote", "add", "upstream", parent]);
      const stored = yield* Deferred.make<void>();
      const service = yield* makeService({
        ...repositories,
        stored,
        identity: {
          ...ACME_APP,
          canonicalKey: "github.com/parent/app",
          displayName: "parent/app",
          owner: "parent",
          origin: { canonicalKey: "github.com/acme/app", remoteUrl: repositories.remote },
        },
        locator: { source: "git-remote", remoteName: "upstream", remoteUrl: parent },
        generate: () => Effect.succeed(featureGuide),
      });
      const runs = yield* watchRuns;
      yield* runs.generate(service, reference);
      const result = yield* runs.settled(service, reference);
      assert.notStrictEqual(result.run?._tag, "Failed", JSON.stringify(result.run));
      assert.strictEqual(result.guide?.headSha, repositories.headSha);
    }),
  );

  it.effect("includes settled overview threads after inline threads in settled review", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const settledReview = yield* Deferred.make<string>();
      const stored = yield* Deferred.make<void>();
      const makeComment = (id: string, login: string | null, body: string) => ({
        id,
        author: login === null ? null : { login, name: null, avatarUrl: null },
        body,
        createdAt: "2026-07-01T00:00:00Z",
        url: null,
      });
      const service = yield* makeService({
        ...repositories,
        stored,
        activity: {
          ...activity,
          reviewThreads: [
            {
              id: "inline-resolved",
              path: "src/a.ts",
              line: 3,
              side: "right",
              isResolved: true,
              isOutdated: false,
              comments: [makeComment("c1", "alice", "Keep inline check.")],
            },
          ],
          overviewThreads: [
            {
              id: "overview-resolved",
              path: null,
              line: null,
              side: "right",
              isResolved: true,
              isOutdated: false,
              comments: [makeComment("c2", "bob", "Drop the legacy fallback.")],
            },
            {
              id: "overview-unresolved",
              path: null,
              line: null,
              side: "right",
              isResolved: false,
              isOutdated: false,
              comments: [makeComment("c3", "carol", "Still open.")],
            },
            {
              id: "overview-outdated",
              path: null,
              line: null,
              side: "right",
              isResolved: false,
              isOutdated: true,
              comments: [makeComment("c4", "dave", "Old approach replaced.")],
            },
          ],
        },
        generate: (input) =>
          Deferred.succeed(settledReview, input.settledReview).pipe(Effect.as({ stops: [] })),
      });
      yield* service.generate(reference);
      assert.strictEqual(
        yield* Deferred.await(settledReview),
        [
          "- src/a.ts (resolved, alice): Keep inline check.",
          "- overview (resolved, bob): Drop the legacy fallback.",
          "- overview (outdated, dave): Old approach replaced.",
        ].join("\n"),
      );
      yield* Deferred.await(stored);
    }),
  );

  it.effect.each(["feature", "upper"] as const)(
    "measures a pull request landed by merging %s from before the merge",
    (branch) =>
      Effect.gen(function* () {
        const repositories = yield* makeRepositories;
        const { remote } = repositories;
        yield* git(remote, ["checkout", "--quiet", "stack-base"]);
        yield* git(remote, ["merge", "--quiet", "--no-ff", "-m", "Land it", branch]);
        const stored = yield* Deferred.make<void>();
        const service = yield* makeService({
          ...repositories,
          stored,
          detail: { state: "merged", mergedAt: "2026-07-03T00:00:00Z" },
          generate: () => Effect.succeed({ stops: [] }),
        });
        const runs = yield* watchRuns;
        yield* runs.generate(service, reference);
        const result = yield* runs.settled(service, reference);
        assert.notStrictEqual(result.run?._tag, "Failed", JSON.stringify(result.run));
        assert.deepStrictEqual(result.guide?.stops[0]?.files, [{ path: "feature.txt" }]);
      }),
  );
});
