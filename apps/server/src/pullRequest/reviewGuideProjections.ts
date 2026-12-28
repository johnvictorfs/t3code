// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Path has no matchesGlob.
import * as NodePath from "node:path";

import { type PullRequestProjectionsInput } from "@t3tools/contracts/pullRequest";
import {
  ProjectionCompatibility,
  type ReviewGuideProjections,
} from "@t3tools/contracts/pullRequestReviewGuide";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import { compareGuideExports } from "./reviewGuideExports.ts";
import type { ProjectionCache } from "./projectionCache.ts";
import { compilerDirectory, makeTypeScriptComparison } from "./reviewGuideTypeScript.ts";
import { runProjection } from "./projectionProcess.ts";

const Candidate = Schema.Struct({
  id: Schema.String,
  title: Schema.NonEmptyString,
  extractor: Schema.String,
  requiresTrust: Schema.Boolean,
  needs: Schema.optionalKey(Schema.Array(Schema.Struct({ kind: Schema.String }))),
  definition: Schema.optionalKey(
    Schema.Struct({ inputs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) }),
  ),
  basis: Schema.Struct({
    file: Schema.optionalKey(Schema.String),
    project: Schema.optionalKey(Schema.String),
    packages: Schema.optionalKey(Schema.Array(Schema.Struct({ project: Schema.String }))),
  }),
});
const decodeList = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ candidates: Schema.Array(Candidate) })),
);
const identifier = /^[a-zA-Z0-9][\w.-]*$/;
const definitionsFolder = ".github/projections/";
const decodeDefinition = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      title: Schema.NonEmptyString,
      extractor: Schema.Struct({ access: Schema.Literal("files") }),
      relevance: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
);
const Revision = Schema.Struct({
  extraction: Schema.Struct({
    entities: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.optional(Schema.String),
        data: Schema.optional(
          Schema.Struct({
            table: Schema.optional(Schema.Unknown),
            type: Schema.optional(Schema.Unknown),
            signature: Schema.optional(Schema.Unknown),
          }),
        ),
      }),
    ),
    relationships: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        from: Schema.String,
        to: Schema.String,
        label: Schema.optional(Schema.String),
      }),
    ),
  }),
});
const Comparison = Schema.Struct({
  before: Revision,
  after: Revision,
  comparison: Schema.Struct({
    metadata: Schema.optional(
      Schema.Struct({
        compatibility: Schema.optional(
          Schema.Struct({
            counts: Schema.Struct({
              breaking: Schema.Number,
              unknown: Schema.Number,
              additive: Schema.Number,
              compatible: Schema.Number,
            }),
            changes: Schema.Record(Schema.String, ProjectionCompatibility),
          }),
        ),
      }),
    ),
    changes: Schema.Array(
      Schema.Struct({
        id: Schema.optional(Schema.String),
        status: Schema.String,
        before: Schema.Array(Schema.String),
        after: Schema.Array(Schema.String),
      }),
    ),
  }),
});
const decodeComparison = Schema.decodeEffect(Schema.fromJsonString(Comparison));

// The CLI payload includes source. Only report schema fields, array indexes and kinds.
function describeIssue(issue: SchemaIssue.Issue, path: readonly PropertyKey[] = []): string {
  switch (issue._tag) {
    case "Pointer":
      return describeIssue(issue.issue, [...path, ...issue.path]);
    case "Encoding":
    case "Filter":
      return describeIssue(issue.issue, path);
    case "Composite":
    case "AnyOf":
      if (issue.issues[0]) {
        return describeIssue(issue.issues[0], path);
      }
      break;
    case "InvalidType": {
      let actual = "unknown";
      if (SchemaIssue.hasInput(issue)) {
        actual = typeof issue.input;
        if (Array.isArray(issue.input)) {
          actual = "array";
        } else if (issue.input === null) {
          actual = "null";
        }
      }
      return `${path.map(String).join(".")}: expected ${issue.ast._tag}, received ${actual}`;
    }
  }
  return `${path.map(String).join(".")}: ${issue._tag}`;
}

function changeLabels(document: typeof Comparison.Type) {
  const truncate = (text: string) => (text.length > 240 ? `${text.slice(0, 239)}…` : text);
  const labels = ({ extraction }: typeof Revision.Type) => {
    const names = new Map(extraction.entities.map((entity) => [entity.id, entity.label]));
    for (const { id, label, data } of extraction.entities) {
      if (typeof data?.signature === "string" && data.signature) {
        names.set(id, data.signature);
      } else if (label && typeof data?.table === "string" && names.has(data.table)) {
        const type = typeof data.type === "string" ? `: ${data.type}` : "";
        names.set(id, `${names.get(data.table)}.${label}${type}`);
      }
    }
    for (const edge of extraction.relationships) {
      const from = names.get(edge.from);
      const to = names.get(edge.to);
      if (from && to && edge.label) {
        names.set(edge.id, `${from} → ${to} ${edge.label}`);
      }
    }
    return names;
  };
  const before = labels(document.before);
  const after = labels(document.after);
  const changes: Array<NonNullable<ReviewGuideProjections["images"][number]["changes"]>[number]> =
    [];
  const entities = new Set(
    [...document.before.extraction.entities, ...document.after.extraction.entities].map(
      (item) => item.id,
    ),
  );
  const classifications = document.comparison.metadata?.compatibility?.changes;
  for (const change of document.comparison.changes) {
    const { status } = change;
    if (status !== "added" && status !== "removed" && status !== "modified") {
      continue;
    }
    const names = status === "removed" ? before : after;
    const ids = status === "removed" ? change.before : change.after;
    for (const id of ids) {
      const label = names.get(id);
      if (label) {
        const previous = status === "modified" ? before.get(id) : undefined;
        const compatibility = change.id && classifications?.[change.id];
        changes.push({
          id,
          status,
          label: truncate(label),
          ...(previous && previous !== label ? { previous: truncate(previous) } : {}),
          ...(entities.has(id) && id.length <= 4096 ? { entity: true } : {}),
          ...(compatibility ? { compatibility } : {}),
        });
      }
    }
  }
  if (classifications) {
    const rank = { breaking: 0, unknown: 1, additive: 2, compatible: 3 };
    changes.sort(
      (a, b) =>
        (a.compatibility ? rank[a.compatibility.level] : 4) -
        (b.compatibility ? rank[b.compatibility.level] : 4),
    );
  }
  return changes.slice(0, 100);
}

const workspaceGraph = Schema.fromJsonString(
  Schema.Struct({
    extraction: Schema.Struct({
      entities: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          label: Schema.optional(Schema.String),
          data: Schema.optional(
            Schema.Struct({
              workspaceMember: Schema.optional(Schema.Boolean),
              path: Schema.optional(Schema.String),
            }),
          ),
        }),
      ),
      relationships: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String })),
    }),
  }),
);

function downstream({ extraction }: typeof workspaceGraph.Type, files: readonly string[]) {
  const names = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const { id, label, data } of extraction.entities) {
    if (data?.workspaceMember && data.path && data.path !== ".") {
      names.set(id, label ?? data.path);
      owners.set(data.path, id);
    }
  }
  const changed = new Set<string>();
  for (const file of files) {
    let dir = file;
    while (dir.includes("/")) {
      dir = dir.slice(0, dir.lastIndexOf("/"));
      const owner = owners.get(dir);
      if (owner) {
        changed.add(owner);
        break;
      }
    }
  }
  const consumers = new Map<string, Set<string>>();
  for (const { from, to } of extraction.relationships) {
    if (names.has(from) && names.has(to) && from !== to) {
      const parents = consumers.get(to) ?? new Set<string>();
      parents.add(from);
      consumers.set(to, parents);
    }
  }
  const labels = (ids: Set<string>) => [...ids].map((id) => names.get(id)!).sort();
  return [...changed].flatMap((id) => {
    const direct = consumers.get(id);
    if (!direct) {
      return [];
    }
    const visited = new Set([id, ...direct]);
    for (const current of visited) {
      for (const parent of consumers.get(current) ?? []) {
        visited.add(parent);
      }
    }
    visited.delete(id);
    return [
      {
        workspace: names.get(id)!,
        direct: labels(direct),
        indirect: labels(visited.difference(direct)),
      },
    ];
  });
}

const manifest =
  /(^|\/)(package\.json|yarn\.lock|pnpm-(lock|workspace)\.yaml|package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|\.yarnrc\.yml)$/;

function matchingPaths(candidate: typeof Candidate.Type, files: readonly string[]) {
  if (candidate.requiresTrust || !identifier.test(candidate.id)) {
    return [];
  }
  if (candidate.extractor === "workspace-dependencies") {
    return files.filter((file) => manifest.test(file));
  }
  if (candidate.extractor === "typescript-public-api") {
    const { project, packages } = candidate.basis;
    return files.filter(
      (file) =>
        /\.[cm]?tsx?$/i.test(file) &&
        (!project || project === "." || file.startsWith(`${project}/`)) &&
        (!packages || packages.some((pkg) => file.startsWith(`${pkg.project}/`))),
    );
  }
  if (candidate.basis.file) {
    return files.filter((file) => file === candidate.basis.file);
  }
  return [];
}

export const makeGuideProjections = Effect.fn("ReviewGuideProjections.make")(function* () {
  const vcs = yield* VcsProcess.VcsProcess;
  const fs = yield* FileSystem.FileSystem;
  const prepareApi = yield* makeTypeScriptComparison();
  const typescript = yield* compilerDirectory(yield* Path.Path).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const definitions = Effect.fn("ReviewGuideProjections.definitions")(function* (cwd: string) {
    return yield* vcs
      .run({
        operation: "ReviewGuideProjections.definitions",
        command: "git",
        cwd,
        args: ["rev-parse", "--verify", "--quiet", "refs/t3/projections^{commit}"],
        allowNonZeroExit: true,
      })
      .pipe(
        Effect.map(
          ({ stdout }) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.exec(stdout.trim())?.[0] ?? null,
        ),
        Effect.orElseSucceed(() => null),
      );
  });

  const project = Effect.fn("ReviewGuideProjections.compare")(function* (
    cwd: string,
    base: string,
    head: string,
    files: readonly string[],
    viewerId?: string,
    report?: (progress: NonNullable<ReviewGuideProjections["progress"]>) => Effect.Effect<void>,
    reuse?: { cache: ProjectionCache; projectKey: string },
    focus?: PullRequestProjectionsInput["focus"],
    definitionsCommit?: string | null,
  ) {
    const pinned = definitionsCommit === undefined ? yield* definitions(cwd) : definitionsCommit;
    const local = new Set<string>();
    let impact: ReviewGuideProjections["impact"];
    let workspaceId: string | undefined;
    const images: Array<ReviewGuideProjections["images"][number]> = [];
    const viewers: Array<{ id: string; title: string }> = [];
    let typescriptApiUnavailable = false;
    let timedOut = false;
    const run = (args: string[], stage: string, directory = cwd, env?: NodeJS.ProcessEnv) =>
      runProjection(
        vcs,
        {
          operation: "ReviewGuideProjections.compare",
          args,
          cwd: directory,
          maxOutputBytes: 16 * 1024 * 1024,
          ...(env ? { env } : {}),
        },
        { stage },
      );

    const pinnedMatches = Effect.fn("ReviewGuideProjections.pinnedMatches")(
      function* (sha: string) {
        const git = (args: string[]) =>
          vcs.run({
            operation: "ReviewGuideProjections.definitions",
            command: "git",
            cwd,
            args,
            maxOutputBytes: 256 * 1024,
          });
        const matches: Array<{ candidate: typeof Candidate.Type; paths: string[] }> = [];
        const tree = yield* git(["ls-tree", "-d", "--name-only", sha, definitionsFolder]);
        for (const entry of tree.stdout.split("\n")) {
          const id = entry.slice(definitionsFolder.length);
          if (!entry.startsWith(definitionsFolder) || !identifier.test(id)) {
            continue;
          }
          const definition = yield* Effect.gen(function* () {
            if (id.startsWith("t3-")) {
              return yield* Effect.fail({ _tag: "ReservedProjectionId" } as const);
            }
            const file = `${sha}:${definitionsFolder}${id}/projection.json`;
            const { stdout } = yield* git(["show", file]);
            const decoded = yield* decodeDefinition(stdout, { reportInput: true });
            if (decoded.id !== id) {
              return yield* Effect.fail({ _tag: "ProjectionIdMismatch" } as const);
            }
            return decoded;
          }).pipe(Effect.result);
          if (Result.isFailure(definition)) {
            yield* Effect.logWarning(
              "Skipped local projection definition",
              id,
              definition.failure._tag === "SchemaError"
                ? describeIssue(definition.failure.issue)
                : definition.failure._tag,
            );
            continue;
          }
          const { title, relevance } = definition.success;
          const paths = files.filter(
            (file) =>
              !relevance || relevance.some((glob) => NodePath.posix.matchesGlob(file, glob)),
          );
          if (paths.length) {
            local.add(id);
            matches.push({
              paths,
              candidate: { id, title, extractor: "custom", requiresTrust: true, basis: {} },
            });
          }
        }
        return matches;
      },
      Effect.catch((error) =>
        Effect.logWarning("Could not list local projection definitions", error._tag).pipe(
          Effect.as([]),
        ),
      ),
    );

    const discover = Effect.gen(function* () {
      const discovery = yield* run(["explore", "--list", "--json"], "discover");
      const { candidates } = yield* decodeList(discovery.stdout, { reportInput: true });
      workspaceId = candidates.find(
        (item) =>
          item.extractor === "workspace-dependencies" &&
          !item.requiresTrust &&
          /^[\w.-]+$/.test(item.id),
      )?.id;
      const matches = candidates
        .map((candidate) => ({ candidate, paths: matchingPaths(candidate, files) }))
        .filter(({ paths }) => paths.length > 0)
        .filter(({ candidate }) => {
          if (candidate.extractor !== "typescript-public-api" || candidate.definition?.inputs) {
            return true;
          }
          return !candidate.needs?.some((need) => need.kind === "install");
        })
        .sort(
          (a, b) =>
            Number(a.candidate.extractor === "typescript-public-api") -
            Number(b.candidate.extractor === "typescript-public-api"),
        );
      const terraform = files.filter((file) => file.endsWith(".tf"));
      if (terraform.length) {
        matches.unshift({
          paths: terraform,
          candidate: {
            id: "t3-terraform",
            title: "Terraform modules",
            extractor: "terraform-modules",
            requiresTrust: false,
            basis: {},
          },
        });
      }
      // Applications have no package entrypoint for Projections to discover.
      const covered = new Set(
        matches.flatMap(({ candidate, paths }) =>
          candidate.extractor === "typescript-public-api" ? paths : [],
        ),
      );
      const groups = new Map<string, string[]>();
      const configs = new Map<string, boolean>();
      for (const file of files) {
        if (
          !/\.[cm]?tsx?$/i.test(file) ||
          covered.has(file) ||
          file.split("/").some((part) => !part || part === ".." || part === ".")
        ) {
          continue;
        }
        const parts = file.split("/");
        parts.pop();
        while (true) {
          const project = parts.join("/") || ".";
          const config = `${cwd}/${project}/tsconfig.json`;
          if (!configs.has(config)) {
            configs.set(config, yield* fs.exists(config));
          }
          if (configs.get(config)) {
            const paths = groups.get(project) ?? [];
            paths.push(file);
            groups.set(project, paths);
            break;
          }
          if (!parts.length) {
            typescriptApiUnavailable = true;
            break;
          }
          parts.pop();
        }
      }
      if (groups.size) {
        const projects = [...groups.keys()];
        const filesByProject = [...groups.values()];
        matches.push({
          paths: filesByProject.flat(),
          candidate: {
            id: "t3-changed-api",
            title: "TypeScript API · changed files",
            extractor: "typescript-public-api",
            requiresTrust: false,
            basis: { packages: projects.map((project) => ({ project })) },
            definition: {
              inputs: {
                entrypoints: filesByProject.map((paths) =>
                  Object.fromEntries(paths.map((file) => [`./${file}`, file])),
                ),
                tsconfigs: projects.map((project) =>
                  project === "." ? "tsconfig.json" : `${project}/tsconfig.json`,
                ),
              },
            },
          },
        });
      }
      const own = pinned ? yield* pinnedMatches(pinned) : [];
      return [...own, ...matches.filter(({ candidate }) => !local.has(candidate.id))];
    });
    const compare = Effect.fn("ReviewGuideProjections.render")(function* (
      candidate: typeof Candidate.Type,
      options: string[],
    ) {
      const inputs = candidate.definition?.inputs;
      const stage = viewerId ? "html" : "png";
      if (pinned && local.has(candidate.id)) {
        // Only the user sets refs/t3/projections (git update-ref); no fetch or checkout of a PR
        // writes it. It was resolved once to this SHA, so only code the user pinned runs, and only
        // file-only extractors pass, so the CLI never installs or prepares the PR's dependencies.
        // Never pass --trust for another candidate or with a working-tree definition.
        return yield* run(
          [
            "compare",
            `${base}..${head}`,
            "-p",
            candidate.id,
            "--definition-revision",
            pinned,
            "--trust",
            "--json",
            ...options,
          ],
          stage,
          cwd,
          typescript ? { PROJECTIONS_TYPESCRIPT: typescript } : undefined,
        );
      }
      if (candidate.id === "t3-terraform") {
        // Use the file-only extractor, never the plan-based candidate from discovery.
        const dir = yield* fs.makeTempDirectoryScoped();
        const common = yield* vcs.run({
          operation: "ReviewGuideProjections.gitDir",
          command: "git",
          cwd,
          args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        });
        yield* vcs.run({
          operation: "ReviewGuideProjections.init",
          command: "git",
          cwd: dir,
          args: ["init", "--quiet"],
        });
        yield* fs.writeFileString(
          `${dir}/.git/objects/info/alternates`,
          `${common.stdout.trim()}/objects\n`,
          { flag: "wx" },
        );
        // Projections records HEAD as the origin of the working-tree definition.
        yield* vcs.run({
          operation: "ReviewGuideProjections.pinDefinition",
          command: "git",
          cwd: dir,
          args: ["update-ref", "HEAD", head],
        });
        const folder = `${dir}/.projections/t3-terraform`;
        yield* fs.makeDirectory(folder, { recursive: true });
        yield* fs.writeFileString(
          `${folder}/projection.json`,
          '{"id":"t3-terraform","title":"Terraform modules","extractor":"terraform-modules","renderer":"infrastructure"}',
        );
        return yield* run(
          [
            "compare",
            `${base}..${head}`,
            "-p",
            candidate.id,
            "--definition-revision",
            "working-tree",
            "--json",
            ...options,
          ],
          stage,
          dir,
        );
      }
      if (candidate.extractor === "typescript-public-api" && inputs) {
        const packages = candidate.basis.packages;
        const projects = new Set<string>();
        if (candidate.basis.project) {
          projects.add(candidate.basis.project);
        }
        const scoped = { ...inputs };
        if (packages) {
          for (const { project } of packages) {
            if (project === "." || files.some((file) => file.startsWith(`${project}/`))) {
              projects.add(project);
            }
          }
          for (const key of ["entrypoints", "tsconfigs"]) {
            const values = inputs[key];
            if (Array.isArray(values) && values.length === packages.length) {
              scoped[key] = packages.flatMap(({ project }, index) =>
                projects.has(project) ? [values[index]] : [],
              );
            }
          }
        }
        const args = yield* prepareApi(
          cwd,
          base,
          head,
          candidate.title,
          scoped,
          projects,
          candidate.id === "t3-changed-api",
          reuse,
        );
        if (viewerId) {
          return yield* run(["compare", ...args, "--json", ...options], stage);
        }
        // Large type graphs can exceed the process stdout limit and leave invalid JSON.
        const directory = yield* fs.makeTempDirectoryScoped();
        const output = `${directory}/comparison.json`;
        const result = yield* run(
          ["compare", ...args, "--json", "--output", output, ...options],
          stage,
        );
        if ((yield* fs.stat(output)).size > 64 * 1024 * 1024) {
          return yield* Effect.fail({ _tag: "ProjectionComparisonTooLarge" } as const);
        }
        return { ...result, stdout: yield* fs.readFileString(output) };
      }
      return yield* run(
        [
          "compare",
          `${base}..${head}`,
          "-p",
          candidate.id,
          "--definition-revision",
          "working-tree",
          "--json",
          ...options,
        ],
        stage,
      );
    }, Effect.scoped);

    // Each offline page bundles the renderer. Only send the page the user has opened.
    if (viewerId !== undefined) {
      const page = yield* Effect.gen(function* () {
        const match = (yield* discover).find(({ candidate }) => candidate.id === viewerId);
        if (!match) {
          return yield* Effect.fail({ _tag: "NoMatchingProjection" } as const);
        }
        const directory = yield* fs.makeTempDirectoryScoped();
        const path = `${directory}/viewer.html`;
        if (report) {
          yield* report({ stage: "interactive", title: match.candidate.title, index: 1, total: 1 });
        }
        yield* compare(match.candidate, ["--html", path]);
        if ((yield* fs.stat(path)).size > 12 * 1024 * 1024) {
          return yield* Effect.fail({ _tag: "ProjectionHtmlTooLarge" } as const);
        }
        return yield* fs.readFileString(path);
      }).pipe(Effect.scoped, Effect.timeout("210 seconds"), Effect.result);
      if (Result.isFailure(page)) {
        yield* Effect.logWarning("Could not export projection HTML", page.failure._tag);
        if (
          page.failure._tag === "TimeoutError" ||
          page.failure._tag === "VcsProcessTimeoutError"
        ) {
          return { status: "timeout", images } satisfies ReviewGuideProjections;
        }
        return { status: "failed", images } satisfies ReviewGuideProjections;
      }
      return {
        status: "complete",
        images,
        html: page.success,
      } satisfies ReviewGuideProjections;
    }

    const collect = Effect.gen(function* () {
      const matches = (yield* discover).filter(
        ({ candidate }) => !focus || candidate.id === focus.projection,
      );
      const directory = yield* fs.makeTempDirectoryScoped();
      let failed = false;
      if (!focus && workspaceId && files.some((file) => file.includes("/"))) {
        const revision = files.some((file) => manifest.test(file)) ? head : base;
        const output = `${directory}/workspaces.json`;
        const build = run(
          [
            "show",
            revision,
            "-p",
            workspaceId,
            "--definition-revision",
            "working-tree",
            "--json",
            "--output",
            output,
          ],
          "impact",
        ).pipe(Effect.as("present" as const));
        const graph = reuse
          ? reuse.cache.extraction(
              `workspace-v1:${reuse.projectKey}:${revision}:${workspaceId}`,
              output,
              build,
            )
          : build;
        const result = yield* graph.pipe(
          Effect.andThen(fs.readFileString(output)),
          Effect.flatMap(Schema.decodeEffect(workspaceGraph)),
          Effect.result,
        );
        if (Result.isSuccess(result)) {
          impact = downstream(result.success, files);
        } else {
          failed = true;
          yield* Effect.logWarning("Could not load workspace dependencies", result.failure._tag);
        }
      }
      // Limit the total payload, not the number of candidates. Empty matches cost no space.
      let remaining = 1536 * 1024;
      for (const [index, { candidate, paths }] of matches.entries()) {
        if (report) {
          yield* report({
            stage: "render",
            title: candidate.title,
            index: index + 1,
            total: matches.length,
          });
        }
        const path = `${directory}/${candidate.id}.png`;
        const result = yield* Effect.result(
          Effect.gen(function* () {
            // The detached checkout contains PR code. Only pinned local definitions get trust.
            const output = yield* compare(candidate, [
              "--theme",
              "dark",
              ...(focus ? [`--entity=${focus.entity}`] : ["--focus", "changes"]),
              "--frame",
              "card",
              "--fit",
              "--height",
              "1200",
              "--png",
              path,
            ]);
            const document = yield* decodeComparison(output.stdout, { reportInput: true });
            if (document.comparison.changes.length === 0) {
              return;
            }
            viewers.push({ id: candidate.id, title: candidate.title });
            const stat = yield* fs.stat(path);
            if (stat.size > remaining) {
              yield* Effect.logWarning(
                "Guide projection exceeds the image size limit",
                candidate.id,
              );
              failed = true;
              return;
            }
            const bytes = yield* fs.readFile(path);
            const dimensions = readImageDimensions(bytes);
            if (!dimensions) {
              yield* Effect.logWarning("Guide projection has invalid dimensions", candidate.id);
              failed = true;
              return;
            }
            images.push({
              projection: candidate.id,
              ...(document.comparison.metadata?.compatibility
                ? { compatibility: document.comparison.metadata.compatibility.counts }
                : {}),
              title: candidate.title,
              changes: changeLabels(document),
              paths,
              png: Buffer.from(bytes).toString("base64"),
              ...dimensions,
            });
            remaining -= bytes.length;
          }),
        );
        if (Result.isFailure(result)) {
          if (result.failure._tag === "VcsProcessTimeoutError") {
            timedOut = true;
          }
          if (candidate.extractor === "typescript-public-api") {
            typescriptApiUnavailable = true;
            failed = true;
          } else {
            failed = true;
            // HTML export works without the browser needed for PNG capture.
            if (!viewers.some((viewer) => viewer.id === candidate.id)) {
              viewers.push({ id: candidate.id, title: candidate.title });
            }
          }
          yield* Effect.logWarning(
            "Could not render guide projection",
            candidate.id,
            result.failure._tag === "SchemaError"
              ? describeIssue(result.failure.issue)
              : result.failure._tag,
          );
        }
      }
      return failed;
    });

    const [result, exportsResult] = yield* Effect.all(
      [
        // A mixed PR can need both package and app extractions. Leave 30s for checkout and delivery.
        collect.pipe(Effect.scoped, Effect.timeout("270 seconds"), Effect.result),
        compareGuideExports(cwd, base, head, focus ? [] : files).pipe(
          Effect.provideService(VcsProcess.VcsProcess, vcs),
          Effect.result,
        ),
      ],
      { concurrency: 2 },
    );
    let status: ReviewGuideProjections["status"] = "complete";
    if (Result.isFailure(result)) {
      status = "failed";
      if (result.failure._tag === "VcsProcessSpawnError") {
        status = "unavailable";
      } else if (
        result.failure._tag === "TimeoutError" ||
        result.failure._tag === "VcsProcessTimeoutError"
      ) {
        status = "timeout";
      }
      yield* Effect.logWarning(
        "Guide projections unavailable",
        result.failure._tag === "SchemaError"
          ? describeIssue(result.failure.issue)
          : result.failure._tag,
      );
    } else if (timedOut) {
      status = "timeout";
    } else if (result.success) {
      status = "failed";
    }
    if (Result.isFailure(exportsResult)) {
      yield* Effect.logWarning("Could not compare source exports", exportsResult.failure._tag);
      return { status: "failed" as const, images, viewers };
    }
    return {
      status,
      images,
      ...(impact?.length ? { impact } : {}),
      ...(viewers.length ? { viewers } : {}),
      ...(typescriptApiUnavailable ? { typescriptApiUnavailable } : {}),
      ...(exportsResult.success.length ? { exports: exportsResult.success } : {}),
    };
  });
  return Object.assign(project, { definitions });
});
