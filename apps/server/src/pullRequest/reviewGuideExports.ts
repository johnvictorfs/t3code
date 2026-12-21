import * as NodeModule from "node:module";

import * as Effect from "effect/Effect";
import type * as TS from "typescript";

import * as VcsProcess from "../vcs/VcsProcess.ts";

export const requireCompiler = NodeModule.createRequire(import.meta.url);

function declaredExports(ts: typeof TS, path: string, source: string) {
  const names = new Set<string>();
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const typescript = /\.[cm]?tsx?$/i.test(path);
  const printer = ts.createPrinter({ removeComments: true, omitTrailingSemicolon: true });
  const print = (node: TS.Node) => printer.printNode(ts.EmitHint.Unspecified, node, file).trim();
  const annotation = (type: TS.TypeNode | undefined) => (type ? `: ${print(type)}` : "");
  const signature = (name: string, fn: TS.SignatureDeclaration) => {
    const generics = fn.typeParameters?.map(print).join(", ");
    const parameters = fn.parameters.map((param) => {
      const rest = param.dotDotDotToken ? "..." : "";
      const optional = param.questionToken || param.initializer ? "?" : "";
      return `${rest}${print(param.name)}${optional}${annotation(param.type)}`;
    });
    return `${name}${generics ? `<${generics}>` : ""}(${parameters.join(", ")})${annotation(fn.type)}`;
  };
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const item of clause.elements) {
          names.add(item.name.text);
        }
      } else if (clause) {
        names.add(clause.name.text);
      } else if (statement.moduleSpecifier) {
        names.add(`* from ${statement.moduleSpecifier.getText(file)}`);
      }
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      names.add(statement.isExportEquals ? "export =" : "default");
      continue;
    }
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
    if (!modifiers?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword)) {
      continue;
    }
    const isDefault = modifiers.some((item) => item.kind === ts.SyntaxKind.DefaultKeyword);
    if (typescript && ts.isFunctionDeclaration(statement)) {
      names.add(
        signature(isDefault || !statement.name ? "default" : statement.name.text, statement),
      );
    } else if (
      typescript &&
      (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement))
    ) {
      names.add(print(statement).replace(/^export /, ""));
    } else if (isDefault) {
      names.add("default");
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) {
          continue;
        }
        const { name, initializer, type } = declaration;
        if (typescript && type) {
          names.add(name.text + annotation(type));
        } else if (
          typescript &&
          initializer &&
          (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
        ) {
          names.add(signature(name.text, initializer));
        } else {
          names.add(name.text);
        }
      }
    } else if (ts.isDeclarationStatement(statement) && statement.name) {
      names.add(statement.name.getText(file));
    }
  }
  return names;
}

// Read blobs, not the working tree: deleted files and the old side of a change matter too.
export const compareGuideExports = Effect.fn("ReviewGuideProjections.exports")(function* (
  cwd: string,
  base: string,
  head: string,
  files: readonly string[],
) {
  const paths = files.filter((path) => /\.[cm]?[jt]sx?$/i.test(path));
  if (!paths.length) {
    return [];
  }
  const vcs = yield* VcsProcess.VcsProcess;
  const result = yield* vcs.run({
    operation: "ReviewGuideProjections.exports",
    command: "git",
    cwd,
    args: ["cat-file", "--batch", "-z"],
    stdin: paths.map((path) => `${base}:${path}\0${head}:${path}\0`).join(""),
    maxOutputBytes: 32 * 1024 * 1024,
    timeoutMs: 15_000,
  });
  return yield* Effect.tryPromise({
    try: async () => {
      if (result.stdoutTruncated || result.stdoutInvalidUtf8) {
        throw new Error("Incomplete export comparison");
      }
      const ts = requireCompiler("typescript") as typeof TS;
      const data = Buffer.from(result.stdout);
      let offset = 0;
      const read = (path: string, revision: string) => {
        const missing = Buffer.from(`${revision}:${path} missing\n`);
        if (data.subarray(offset, offset + missing.length).equals(missing)) {
          offset += missing.length;
          return new Set<string>();
        }
        const end = data.indexOf(10, offset);
        const header = /^\w+ blob (\d+)$/.exec(data.toString("utf8", offset, end));
        if (!header || end + Number(header[1]) + 2 > data.length) {
          throw new Error("Expected a Git blob for the export comparison");
        }
        const size = Number(header[1]);
        offset = end + size + 2;
        return declaredExports(ts, path, data.toString("utf8", end + 1, offset - 1));
      };
      return paths.flatMap((path) => {
        const before = read(path, base);
        const after = read(path, head);
        const added = [...after].filter((name) => !before.has(name));
        const removed = [...before].filter((name) => !after.has(name));
        return added.length || removed.length ? [{ path, added, removed }] : [];
      });
    },
    catch: (cause) => ({ _tag: "ExportComparisonError" as const, cause }),
  });
});
