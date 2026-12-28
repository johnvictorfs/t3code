import { ReviewGuideProjections } from "@t3tools/contracts/pullRequestReviewGuide";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";

import { withWorkspaceLease } from "../workspace/workspaceLease.ts";

const codec = Schema.fromJsonString(ReviewGuideProjections);
export const makeProjectionCache = Effect.fn("ProjectionCache.make")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const directory = path.join(root, "pr-projections");
  let maxAge = Duration.toMillis(Duration.days(1));
  let maxBytes = 128 * 1024 * 1024;
  let bytes = 0;
  let retained = new Map<string, number>();

  const prune = Effect.fn("ProjectionCache.prune")(function* () {
    const names = (yield* fs.readDirectory(directory)).filter((name) =>
      /^[a-f0-9]{64}$/.test(name),
    );
    const entries = yield* Effect.forEach(
      names,
      (name) => {
        const file = path.join(directory, name);
        return fs.stat(file).pipe(
          Effect.map((stat) => ({
            file,
            size: Number(stat.size),
            time: Option.getOrNull(stat.mtime)?.getTime() ?? 0,
          })),
        );
      },
      { concurrency: 8 },
    );
    const cutoff = (yield* Clock.currentTimeMillis) - maxAge;
    let total = 0;
    const files = new Map<string, number>();
    for (const entry of entries.sort((a, b) => b.time - a.time)) {
      if (entry.time < cutoff || total + entry.size > maxBytes) {
        yield* fs.remove(entry.file, { force: true });
      } else {
        total += entry.size;
        files.set(entry.file, entry.time);
      }
    }
    bytes = total;
    retained = files;
  });

  const cached = Effect.fn("ProjectionCache.get")(function* <A, E, R>(
    key: string,
    render: Effect.Effect<A, E, R>,
    load: (file: string) => Effect.Effect<A, PlatformError | Schema.SchemaError>,
    store: (file: string, result: A) => Effect.Effect<void, PlatformError | Schema.SchemaError>,
    complete: (result: A) => boolean,
    track?: (file: string) => void,
  ) {
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(key))
      .pipe(Effect.map(Hex.encode), Effect.orDie);
    const file = path.join(directory, hash);
    track?.(file);
    const read = Effect.gen(function* () {
      const stat = yield* fs.stat(file);
      const cutoff = (yield* Clock.currentTimeMillis) - maxAge;
      if (!Option.exists(stat.mtime, (date) => date.getTime() >= cutoff)) {
        return null;
      }
      return yield* load(file);
    }).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read cached projection", cause._tag).pipe(Effect.as(null)),
      ),
    );
    const save = Effect.fn("ProjectionCache.save")(
      function* (result: A) {
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
        const temp = yield* fs.makeTempFileScoped({ directory });
        yield* store(temp, result);
        yield* fs.rename(temp, file);
        yield* withWorkspaceLease(directory, prune());
      },
      Effect.scoped,
      Effect.catch((cause) => Effect.logWarning("Could not store projection", cause._tag)),
    );
    return yield* withWorkspaceLease(
      file,
      Effect.gen(function* () {
        const hit = yield* read;
        if (hit !== null) {
          return hit;
        }
        const result = yield* render;
        if (complete(result)) {
          yield* save(result);
        }
        return result;
      }),
    );
  });
  const get = (
    key: string,
    render: Effect.Effect<ReviewGuideProjections>,
    track?: (file: string) => void,
  ) =>
    cached(
      key,
      render,
      (file) => fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeEffect(codec))),
      (file, result) =>
        Schema.encodeEffect(codec)(result).pipe(
          Effect.flatMap((text) => fs.writeFileString(file, text)),
        ),
      (result) => result.status === "complete",
      track,
    );

  const extraction = <E, R>(
    key: string,
    output: string,
    build: Effect.Effect<"absent" | "present", E, R>,
  ) =>
    cached(
      key,
      build,
      // The comparison owns its copy even if another build evicts the entry.
      (file) => fs.copyFile(file, output).pipe(Effect.as("present" as const)),
      (file) => fs.copyFile(output, file),
      (result) => result === "present",
    );
  const configure = (hours: number, mib: number) =>
    withWorkspaceLease(
      directory,
      Effect.gen(function* () {
        maxAge = Duration.toMillis(Duration.hours(hours));
        maxBytes = mib * 1024 * 1024;
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
        yield* prune();
      }),
    ).pipe(
      Effect.catch((error) => Effect.logWarning("Could not prune projection cache", error._tag)),
    );
  return Object.assign(get, {
    extraction,
    configure,
    size: () => bytes,
    has: (file: string) => retained.has(file),
    expired: (file: string, now: number) => {
      const written = retained.get(file);
      return written !== undefined && written + maxAge <= now;
    },
  });
});

export type ProjectionCache = Effect.Success<ReturnType<typeof makeProjectionCache>>;
