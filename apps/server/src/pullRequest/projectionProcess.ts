import * as Effect from "effect/Effect";

import type * as VcsProcess from "../vcs/VcsProcess.ts";

// Extract only known diagnostics before VcsProcess discards stderr. It can include source and paths.
function diagnostics(stderr: string) {
  const codes = [...new Set(stderr.match(/\bTS\d{4,5}\b/g))].slice(0, 8);
  const count = /TypeScript reported (\d+) errors?/.exec(stderr)?.[1];
  let reason = "unclassified";
  if (
    /Cannot find module|some modules didn't resolve|public API uses didn't resolve|TS2307|TS2688/i.test(
      stderr,
    )
  ) {
    reason = "missing-module";
  } else if (/no `typescript` package|has no compiler API/i.test(stderr)) {
    reason = "missing-compiler";
  } else if (codes.length || count) {
    reason = "type-errors";
  } else if (/symlinks that leave the repository/i.test(stderr)) {
    reason = "external-symlink";
  } else if (/timed out|timeout/i.test(stderr)) {
    reason = "timeout";
  } else if (/chromium|chrome|browser/i.test(stderr)) {
    reason = "browser";
  }
  return { reason, codes, ...(count ? { errorCount: Number(count) } : {}) };
}

export const runProjection = Effect.fn("ReviewGuideProjections.command")(function* (
  vcs: VcsProcess.VcsProcess["Service"],
  input: Pick<VcsProcess.VcsProcessInput, "cwd" | "operation" | "args" | "maxOutputBytes" | "env">,
  context: {
    stage: string;
    side?: string;
    revision?: string;
    dependencies?: boolean;
    workspaceCopies?: number;
  },
) {
  let diagnostic: ReturnType<typeof diagnostics> | undefined;
  yield* Effect.annotateCurrentSpan("projection.stage", context.stage);
  return yield* vcs
    .run({
      ...input,
      command: "projections",
      timeoutMs: context.stage === "discover" ? 45_000 : 120_000,
      classifyFailure: (stderr) => {
        diagnostic = diagnostics(stderr);
        return null;
      },
    })
    .pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Projection command failed", {
          ...context,
          error: error._tag,
          ...diagnostic,
          ...(error._tag === "VcsProcessExitError"
            ? {
                exitCode: error.exitCode,
                stderrTruncated: error.stderrTruncated,
              }
            : {}),
          ...(error._tag === "VcsProcessTimeoutError" ? { timeoutMs: error.timeoutMs } : {}),
        }),
      ),
    );
});
