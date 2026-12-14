import type { ReviewGuideProjections } from "@t3tools/contracts";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import { compareGuideExports } from "./reviewGuideExports.ts";

const Candidate = Schema.Struct({
  id: Schema.String,
  title: Schema.NonEmptyString,
  extractor: Schema.String,
  requiresTrust: Schema.Boolean,
  basis: Schema.Struct({ file: Schema.optionalKey(Schema.String) }),
});
const decodeList = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ candidates: Schema.Array(Candidate) })),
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
    changes: Schema.Array(
      Schema.Struct({
        status: Schema.String,
        before: Schema.Array(Schema.String),
        after: Schema.Array(Schema.String),
      }),
    ),
  }),
});
const decodeComparison = Schema.decodeEffect(Schema.fromJsonString(Comparison));

function changeLabels(document: typeof Comparison.Type) {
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
  const changes: Array<{ id: string; status: "added" | "removed" | "modified"; label: string }> =
    [];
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
        const text = previous && previous !== label ? `${previous} → ${label}` : label;
        changes.push({ id, status, label: text.length > 240 ? `${text.slice(0, 239)}…` : text });
      }
      if (changes.length === 100) {
        return changes;
      }
    }
  }
  return changes;
}

const manifest =
  /(^|\/)(package\.json|yarn\.lock|pnpm-(lock|workspace)\.yaml|package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|\.yarnrc\.yml)$/;

function matchingPaths(candidate: typeof Candidate.Type, files: readonly string[]) {
  if (candidate.requiresTrust || !/^[a-zA-Z0-9][\w.-]*$/.test(candidate.id)) {
    return [];
  }
  if (candidate.extractor === "workspace-dependencies") {
    return files.filter((file) => manifest.test(file));
  }
  if (candidate.extractor === "typescript-public-api") {
    return files.filter((file) => /\.[cm]?tsx?$/i.test(file));
  }
  if (candidate.basis.file) {
    return files.filter((file) => file === candidate.basis.file);
  }
  return [];
}

export const makeGuideProjections = Effect.fn("ReviewGuideProjections.make")(function* () {
  const vcs = yield* VcsProcess.VcsProcess;
  const fs = yield* FileSystem.FileSystem;

  return Effect.fn("ReviewGuideProjections.compare")(function* (
    cwd: string,
    base: string,
    head: string,
    files: readonly string[],
    viewerId?: string,
  ) {
    const images: Array<ReviewGuideProjections["images"][number]> = [];
    const viewers: Array<{ id: string; title: string }> = [];
    let typescriptApiUnavailable = false;
    const run = (args: string[]) =>
      vcs.run({
        operation: "ReviewGuideProjections.compare",
        command: "projections",
        args,
        cwd,
        maxOutputBytes: 16 * 1024 * 1024,
        timeoutMs: 45_000,
      });

    const discover = Effect.gen(function* () {
      const discovery = yield* run(["explore", "--list", "--json"]);
      const { candidates } = yield* decodeList(discovery.stdout);
      return candidates
        .map((candidate) => ({ candidate, paths: matchingPaths(candidate, files) }))
        .filter(({ paths }) => paths.length > 0)
        .sort(
          (a, b) =>
            Number(a.candidate.extractor === "typescript-public-api") -
            Number(b.candidate.extractor === "typescript-public-api"),
        );
    });
    const compare = (id: string, options: string[]) =>
      run([
        "compare",
        `${base}..${head}`,
        "-p",
        id,
        "--definition-revision",
        "working-tree",
        "--json",
        ...options,
      ]);

    // Each offline page bundles the renderer. Only send the page the user has opened.
    if (viewerId !== undefined) {
      const page = yield* Effect.gen(function* () {
        const match = (yield* discover).find(({ candidate }) => candidate.id === viewerId);
        if (!match) {
          return yield* Effect.fail({ _tag: "NoMatchingProjection" } as const);
        }
        const directory = yield* fs.makeTempDirectoryScoped();
        const path = `${directory}/viewer.html`;
        yield* compare(match.candidate.id, ["--html", path]);
        if ((yield* fs.stat(path)).size > 12 * 1024 * 1024) {
          return yield* Effect.fail({ _tag: "ProjectionHtmlTooLarge" } as const);
        }
        return yield* fs.readFileString(path);
      }).pipe(Effect.scoped, Effect.timeout("60 seconds"), Effect.result);
      if (Result.isFailure(page)) {
        yield* Effect.logWarning("Could not export projection HTML", page.failure._tag);
        return { status: "failed", images } satisfies ReviewGuideProjections;
      }
      return { status: "complete", images, html: page.success } satisfies ReviewGuideProjections;
    }

    const collect = Effect.gen(function* () {
      const matches = yield* discover;
      const directory = yield* fs.makeTempDirectoryScoped();
      let failed = false;
      // Limit the total payload, not the number of candidates. Empty matches cost no space.
      let remaining = 1536 * 1024;
      for (const { candidate, paths } of matches) {
        const path = `${directory}/${candidate.id}.png`;
        const result = yield* Effect.result(
          Effect.gen(function* () {
            // The detached checkout contains PR code. Never grant repository trust.
            const output = yield* compare(candidate.id, [
              "--theme",
              "dark",
              "--focus",
              "changes",
              "--frame",
              "card",
              "--fit",
              "--height",
              "1200",
              "--png",
              path,
            ]);
            const document = yield* decodeComparison(output.stdout);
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
          if (candidate.extractor === "typescript-public-api") {
            typescriptApiUnavailable = true;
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
            result.failure._tag,
          );
        }
      }
      return failed;
    });

    const [result, exportsResult] = yield* Effect.all(
      [
        collect.pipe(Effect.scoped, Effect.timeout("60 seconds"), Effect.result),
        compareGuideExports(cwd, base, head, files).pipe(
          Effect.provideService(VcsProcess.VcsProcess, vcs),
          Effect.result,
        ),
      ],
      { concurrency: 2 },
    );
    let status: ReviewGuideProjections["status"] = "complete";
    if (Result.isFailure(result)) {
      status = result.failure._tag === "VcsProcessSpawnError" ? "unavailable" : "failed";
      yield* Effect.logDebug("Guide projections unavailable", result.failure._tag);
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
      ...(viewers.length ? { viewers } : {}),
      ...(typescriptApiUnavailable ? { typescriptApiUnavailable } : {}),
      ...(exportsResult.success.length ? { exports: exportsResult.success } : {}),
    };
  });
});
