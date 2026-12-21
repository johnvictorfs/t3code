import * as NodeOS from "node:os";
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as CheckoutCloner from "../vcs/CheckoutCloner.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { openZipArchive } from "../zipArchive.ts";
import { requireCompiler } from "./reviewGuideExports.ts";
import { runProjection } from "./projectionProcess.ts";
import type { ProjectionCache } from "./projectionCache.ts";

const encodeDefinition = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const isEntryGroups = Schema.is(
  Schema.Array(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
);

const mappings = Schema.Record(Schema.String, Schema.String);
const reviewTypes = Schema.Struct({
  archives: Schema.Array(
    Schema.Struct({ project: Schema.String, name: Schema.String, types: Schema.String }),
  ),
  configs: mappings,
  aliases: Schema.Array(
    Schema.Struct({
      projects: Schema.Array(Schema.String),
      whenExists: Schema.String,
      paths: mappings,
    }),
  ),
});
const decodeReviewTypes = Schema.decodeEffect(Schema.fromJsonString(reviewTypes));
const dependenciesSchema = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));
const decodeManifest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      dependencies: dependenciesSchema,
      devDependencies: dependenciesSchema,
    }),
  ),
);

export const compilerDirectory = (path: Path.Path) =>
  Effect.try({
    try: () =>
      path
        .dirname(requireCompiler.resolve("typescript/package.json"))
        .replace(/app\.asar([\\/])/, "app.asar.unpacked$1"),
    catch: (cause) => ({ _tag: "CompilerUnavailable" as const, cause }),
  });

export const makeTypeScriptComparison = Effect.fn("ReviewGuideTypeScript.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcs = yield* VcsProcess.VcsProcess;
  const clone = yield* CheckoutCloner.CheckoutCloner;
  const restoreTypes = Effect.fn("ReviewGuideTypeScript.restoreTypes")(function* (
    checkout: string,
    projects: ReadonlySet<string>,
    archives: typeof reviewTypes.Type.archives,
  ) {
    // The local Yarn install can predate workspaces introduced on the PR.
    const packages = path.join(checkout, "packages");
    if ((yield* fs.exists(packages)) && (yield* fs.realPath(packages)) === packages) {
      for (const name of yield* fs.readDirectory(packages)) {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
          continue;
        }
        const workspace = path.join(packages, name);
        const manifest = path.join(workspace, "package.json");
        if (!(yield* fs.exists(manifest)) || (yield* fs.realPath(manifest)) !== manifest) {
          continue;
        }
        const pkg = yield* decodeManifest(yield* fs.readFileString(manifest));
        const prefix = pkg.name?.split("/")[0];
        if (!prefix || !/^@[a-z0-9_-]+$/.test(prefix) || pkg.name !== `${prefix}/${name}`) {
          continue;
        }
        const scope = path.join(checkout, "node_modules", prefix);
        if (!(yield* fs.exists(scope)) || (yield* fs.realPath(scope)) !== scope) {
          continue;
        }
        if (!(yield* fs.readDirectory(scope)).includes(name)) {
          yield* fs.symlink(path.relative(scope, workspace), path.join(scope, name));
        }
      }
    }
    for (const { project, name, types } of archives) {
      if (!projects.has(project)) {
        continue;
      }
      const directory = path.join(checkout, path.dirname(project), ".yarn/cache");
      if (!(yield* fs.exists(directory)) || (yield* fs.realPath(directory)) !== directory) {
        continue;
      }
      const manifest = path.join(checkout, project, "package.json");
      if (!(yield* fs.exists(manifest)) || (yield* fs.realPath(manifest)) !== manifest) {
        continue;
      }
      const pkg = yield* decodeManifest(yield* fs.readFileString(manifest));
      const version = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
      if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
        continue;
      }
      const prefix = `${name.replace("/", "-")}-npm-${version}-`;
      const matches = (yield* fs.readDirectory(directory)).filter(
        (file) => file.startsWith(prefix) && file.endsWith(".zip"),
      );
      if (matches.length !== 1) {
        continue;
      }
      const source = path.join(directory, matches[0]!);
      const modules = path.join(checkout, project, "node_modules");
      if ((yield* fs.realPath(path.dirname(modules))) !== path.dirname(modules)) {
        return yield* Effect.fail({ _tag: "InvalidProjectionDependency" as const });
      }
      if (!(yield* fs.exists(modules))) {
        yield* fs.makeDirectory(modules);
      }
      if ((yield* fs.realPath(modules)) !== modules) {
        return yield* Effect.fail({ _tag: "InvalidProjectionDependency" as const });
      }
      const parent = path.join(modules, path.dirname(name));
      const target = path.join(parent, path.basename(name));
      if ((yield* fs.exists(target)) || (yield* fs.realPath(source)) !== source) {
        continue;
      }
      yield* fs.makeDirectory(parent, { recursive: true });
      if ((yield* fs.realPath(parent)) !== parent) {
        return yield* Effect.fail({ _tag: "InvalidProjectionDependency" as const });
      }
      yield* fs.makeDirectory(target);
      const error = () => ({ _tag: "InvalidProjectionArchive" as const });
      const archive = yield* openZipArchive(source, error);
      if (archive.entryCount > 2048) {
        return yield* Effect.fail(error());
      }
      const base = `node_modules/${name}/`;
      let remaining = 8 * 1024 * 1024;
      while (true) {
        const entry = yield* archive.next;
        if (!entry) {
          break;
        }
        if (!entry.fileName.startsWith(base)) {
          continue;
        }
        const file = entry.fileName.slice(base.length);
        if (!/^(?:[\w-]+\/)*[\w.-]+\.d\.ts$/.test(file)) {
          continue;
        }
        remaining -= entry.uncompressedSize;
        if (remaining < 0) {
          return yield* Effect.fail(error());
        }
        const destination = path.join(target, file);
        yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
        const readable = yield* archive.streamEntry(entry);
        yield* NodeStream.fromReadable<Uint8Array, ReturnType<typeof error>>({
          evaluate: () => readable,
          onError: error,
        }).pipe(Stream.run(fs.sink(destination, { flag: "wx" })));
      }
      if (!(yield* fs.exists(path.join(target, types)))) {
        return yield* Effect.fail(error());
      }
      yield* fs.writeFileString(
        path.join(target, "package.json"),
        yield* encodeDefinition({ name, types }),
        { flag: "wx" },
      );
    }
  }, Effect.scoped);

  return Effect.fn("ReviewGuideTypeScript.extract")(function* (
    cwd: string,
    base: string,
    head: string,
    title: string,
    inputs: Readonly<Record<string, unknown>>,
    projects: ReadonlySet<string>,
    changedFiles: boolean,
    reuse?: { cache: ProjectionCache; projectKey: string },
  ) {
    const settingsFile = path.join(NodeOS.homedir(), ".config/t3code/review-types.json");
    const settings = yield* fs.readFileString(settingsFile).pipe(
      Effect.flatMap(decodeReviewTypes),
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.succeed({ archives: [], configs: {}, aliases: [] }),
      ),
    );
    const groups = isEntryGroups(inputs.entrypoints) ? inputs.entrypoints : [];
    const temp = yield* fs.makeTempDirectoryScoped();
    const compiler = yield* compilerDirectory(path);
    // The CLI checks the definition digest, including config names, even for an absent side.
    const configs = Array.isArray(inputs.tsconfigs)
      ? inputs.tsconfigs
      : [inputs.tsconfig ?? "tsconfig.json"];
    const overlays: string[] = [];
    for (const [index, config] of configs.entries()) {
      if (
        typeof config !== "string" ||
        path.isAbsolute(config) ||
        config.split(/[\\/]/).includes("..")
      ) {
        return yield* Effect.fail({ _tag: "InvalidProjectionConfig" as const });
      }
      overlays.push(path.join(path.dirname(config), `tsconfig.t3-${index}.json`));
    }
    const definition = {
      id: "t3-api",
      title,
      inputs: {
        ...inputs,
        ...(Array.isArray(inputs.tsconfigs) ? { tsconfigs: overlays } : { tsconfig: overlays[0] }),
      },
      extractor: "typescript-public-api",
      comparator: "api-compatibility",
      renderer: "api",
      presentation: { versionAttributes: ["value"] },
    };
    const git = (dir: string, args: string[]) =>
      vcs.run({
        operation: "ReviewGuideTypeScript.checkout",
        command: "git",
        cwd: dir,
        args: ["-c", "core.hooksPath=/dev/null", ...args],
      });
    const common = yield* git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const root = yield* fs.realPath(path.dirname(common.stdout.trim()));
    const dependencies = path.join(root, "node_modules");

    // A nested client tsconfig can use dependencies installed by its parent workspace.
    const workspaces = new Set<string>();
    if (clone) {
      for (const project of projects) {
        if (
          path.isAbsolute(project) ||
          project.split(/[\\/]/).some((part) => !part || part === "." || part === "..")
        ) {
          continue;
        }
        const parts = project.split("/");
        while (parts.length) {
          workspaces.add(parts.join("/"));
          parts.pop();
        }
      }
    }
    const fingerprint = Effect.gen(function* () {
      const version = yield* vcs.run({
        command: "projections",
        operation: "ReviewGuideTypeScript.version",
        cwd,
        args: ["--version"],
        timeoutMs: 5000,
      });
      const markers = [path.join(compiler, "package.json")];
      if (clone) {
        for (const workspace of ["", ...workspaces]) {
          const modules = path.join(root, workspace, "node_modules");
          markers.push(
            modules,
            path.join(modules, ".yarn-state.yml"),
            path.join(modules, ".package-lock.json"),
            path.join(modules, ".modules.yaml"),
          );
        }
      }
      const stamps = yield* Effect.forEach(
        markers,
        (file) =>
          fs.stat(file).pipe(
            Effect.map((stat) => [
              file,
              Option.getOrNull(stat.mtime)?.getTime(),
              Number(stat.size),
            ]),
            Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([file, null])),
          ),
        { concurrency: 8 },
      );
      return yield* encodeDefinition([
        "ts-api-v3",
        settings,
        reuse?.projectKey,
        root,
        configs,
        definition,
        changedFiles,
        version.stdout,
        stamps,
      ]);
    });
    const key = reuse ? yield* fingerprint : undefined;
    const build = Effect.fn("ReviewGuideTypeScript.revision")(function* (
      revision: string,
      side: string,
      output: string,
    ) {
      const dir = path.join(temp, side);
      // A shallow local clone can omit PR commits that aren't reachable from a branch.
      yield* git(temp, ["init", "--quiet", dir]);
      yield* fs.writeFileString(
        path.join(dir, ".git/objects/info/alternates"),
        `${path.join(common.stdout.trim(), "objects")}\n`,
        { flag: "wx" },
      );
      yield* git(dir, ["checkout", "--quiet", "--detach", revision]);
      const modules = path.join(dir, "node_modules");
      const definitions = path.join(dir, ".projections");
      // Exclusive creation prevents writing through a path supplied by the PR.
      yield* fs.makeDirectory(definitions);
      yield* fs.makeDirectory(path.join(definitions, "t3-api"));
      const checkout = yield* fs.realPath(dir);
      if (changedFiles) {
        const entries = groups
          .flatMap((group) => Object.values(group))
          .filter((file) => file !== null);
        let present = false;
        for (const file of entries) {
          if (yield* fs.exists(path.join(checkout, file))) {
            present = true;
            break;
          }
        }
        // The CLI needs at least one source file to start the checker. A new or deleted
        // API has none on one side. Use the extractor protocol's absent subject.
        if (entries.length && !present) {
          yield* fs.writeFileString(
            output,
            yield* encodeDefinition({
              protocolVersion: 0,
              schema: "api/v0",
              presence: "absent",
              missingInputs: entries,
              entities: [],
              relationships: [],
            }),
          );
          return "absent" as const;
        }
      }
      for (const [index, config] of configs.entries()) {
        const folder = path.dirname(config);
        const parent = path.join(checkout, folder);
        if (!(yield* fs.exists(parent)) || !(yield* fs.exists(path.join(checkout, config)))) {
          continue;
        }
        if ((yield* fs.realPath(parent)) !== parent) {
          return yield* Effect.fail({ _tag: "InvalidProjectionConfig" as const });
        }
        // Keep module resolution and ambient declarations, not build outputs or project references.
        const overlay = overlays[index]!;
        const entries = Object.values(groups[index] ?? {}).filter((file) => file !== null);
        const files: string[] = [];
        for (const file of entries) {
          if (path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) {
            return yield* Effect.fail({ _tag: "InvalidProjectionConfig" as const });
          }
          if (yield* fs.exists(path.join(checkout, file))) {
            files.push(path.relative(parent, path.join(checkout, file)));
          }
        }
        // A container can augment types without being imported by any entrypoint.
        if (yield* fs.exists(path.join(parent, "src/container.ts"))) {
          const ambient = `t3-container-${index}.d.ts`;
          yield* fs.writeFileString(path.join(parent, ambient), 'import "./src/container.js";\n', {
            flag: "wx",
          });
          files.push(ambient);
        }
        let projectConfig = config;
        const override = Object.entries(settings.configs).find(([prefix]) =>
          entries.every((file) => file.startsWith(prefix)),
        );
        if (entries.length && override && (yield* fs.exists(path.join(checkout, override[1])))) {
          projectConfig = override[1];
        } else if (
          entries.length &&
          entries.every((file) => file.startsWith(`${folder}/tests/`)) &&
          (yield* fs.exists(path.join(parent, "tsconfig.test.json")))
        ) {
          projectConfig = path.join(folder, "tsconfig.test.json");
        } else if (
          entries.some((file) => file.startsWith(`${folder}/src/`)) &&
          (yield* fs.exists(path.join(parent, "tsconfig.app.json")))
        ) {
          projectConfig = path.join(folder, "tsconfig.app.json");
        }
        const paths: Record<string, string[]> = {};
        for (const alias of settings.aliases) {
          if (
            !alias.projects.includes(folder) ||
            !(yield* fs.exists(path.join(checkout, alias.whenExists)))
          ) {
            continue;
          }
          for (const [key, source] of Object.entries(alias.paths)) {
            paths[key] = [`./${path.relative(parent, path.join(checkout, source))}`];
          }
        }
        const options = {
          extends: `./${path.relative(parent, path.join(checkout, projectConfig))}`,
          ...(entries.length ? { files, include: ["**/*.d.ts"] } : {}),
          references: [],
          compilerOptions: {
            ...(Object.keys(paths).length ? { paths } : {}),
            rootDir: path.relative(parent, checkout) || ".",
            composite: false,
            incremental: false,
            noEmit: true,
            emitDeclarationOnly: false,
            skipLibCheck: true,
            // Projections still checks every exported type, but doesn't need a full project build.
            noCheck: true,
          },
        };
        yield* fs.writeFileString(path.join(checkout, overlay), yield* encodeDefinition(options), {
          flag: "wx",
        });
      }
      const hasDependencies = clone !== undefined && (yield* fs.exists(dependencies));
      if (clone && hasDependencies) {
        const source = yield* fs.realPath(dependencies);
        yield* clone(source, modules);
        yield* fs
          .rename(path.join(modules, "typescript"), path.join(temp, `${side}-compiler`))
          .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void));
      } else {
        yield* fs.makeDirectory(modules);
      }
      yield* fs.copy(compiler, path.join(modules, "typescript"));
      let workspaceCopies = 0;
      if (clone) {
        for (const project of workspaces) {
          const source = path.join(root, project, "node_modules");
          const target = path.join(checkout, project);
          if (!(yield* fs.exists(source)) || !(yield* fs.exists(target))) {
            continue;
          }
          // Neither the PR nor the local checkout may redirect a copy through a symlink.
          if ((yield* fs.realPath(source)) !== source || (yield* fs.realPath(target)) !== target) {
            continue;
          }
          const nested = path.join(target, "node_modules");
          yield* clone(source, nested);
          // Resolve the compiler from the root, not the package's own TypeScript version.
          yield* fs
            .rename(
              path.join(nested, "typescript"),
              path.join(temp, `${side}-compiler-${workspaceCopies}`),
            )
            .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void));
          workspaceCopies++;
        }
      }
      yield* restoreTypes(checkout, projects, settings.archives);
      yield* fs.writeFileString(
        path.join(definitions, "t3-api", "projection.json"),
        yield* encodeDefinition(definition),
      );
      yield* runProjection(
        vcs,
        {
          operation: "ReviewGuideTypeScript.show",
          cwd: dir,
          args: ["show", "-p", "t3-api", "--no-cache", "--json", "--output", output],
        },
        {
          stage: "extract",
          side,
          revision: revision.slice(0, 12),
          dependencies: hasDependencies,
          workspaceCopies,
        },
      );
      return "present" as const;
    });
    const extract = Effect.fn("ReviewGuideTypeScript.load")(function* (
      revision: string,
      side: string,
    ) {
      const output = path.join(temp, `${side}.json`);
      const render = build(revision, side, output);
      const presence = yield* reuse && key
        ? reuse.cache.extraction(`${key}:${revision}`, output, render)
        : render;
      return { output, absent: presence === "absent" };
    });
    const [before, after] = yield* Effect.all([extract(base, "before"), extract(head, "after")], {
      concurrency: 2,
    });
    const args = ["--before-extraction", before.output, "--after-extraction", after.output];
    if (before.absent || after.absent) {
      // A cached extraction has no checkout. The raw absent side needs only the definition.
      const dir = path.join(temp, before.absent ? "before" : "after");
      yield* fs.writeFileString(
        path.join(dir, ".projections/t3-api/projection.json"),
        yield* encodeDefinition(definition),
      );
      args.push("--root", dir, "-p", "t3-api");
    }
    return args;
  });
});
