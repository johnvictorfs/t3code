import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

const GuidePath = Schema.NonEmptyString;

export const PullRequestReviewGuideAttention = Schema.Struct({
  kind: Schema.Literals(["tradeoff", "contract", "product", "risk", "accessibility"]),
  note: TrimmedNonEmptyString,
});
export type PullRequestReviewGuideAttention = typeof PullRequestReviewGuideAttention.Type;

export const PullRequestReviewGuideExcerpt = Schema.Struct({
  path: GuidePath,
  side: Schema.Literals(["new", "old"]),
  start: PositiveInt,
  end: PositiveInt,
  caption: Schema.String,
});
export type PullRequestReviewGuideExcerpt = typeof PullRequestReviewGuideExcerpt.Type;

export const PullRequestReviewGuideNote = Schema.Struct({
  path: GuidePath,
  line: PositiveInt,
  title: TrimmedNonEmptyString,
  body: Schema.String,
});
export type PullRequestReviewGuideNote = typeof PullRequestReviewGuideNote.Type;

export const PullRequestReviewGuideStop = Schema.Struct({
  title: TrimmedNonEmptyString,
  summary: Schema.String,
  flow: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        from: Schema.String,
        action: Schema.String,
        to: Schema.String,
        path: GuidePath,
      }),
    ),
  ),
  attention: Schema.NullOr(PullRequestReviewGuideAttention),
  excerpts: Schema.Array(PullRequestReviewGuideExcerpt),
  files: Schema.Array(
    Schema.Struct({
      path: GuidePath,
      note: Schema.optionalKey(Schema.String),
    }),
  ),
  notes: Schema.Array(PullRequestReviewGuideNote),
  questions: Schema.Array(TrimmedNonEmptyString),
});
export type PullRequestReviewGuideStop = typeof PullRequestReviewGuideStop.Type;

export const ProjectionCompatibility = Schema.Struct({
  level: Schema.Literals(["breaking", "unknown", "additive", "compatible"]),
  reason: Schema.String,
});

export const ReviewGuideProjections = Schema.Struct({
  impact: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        workspace: Schema.String,
        direct: Schema.Array(Schema.String),
        indirect: Schema.Array(Schema.String),
      }),
    ),
  ),
  viewers: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: TrimmedNonEmptyString, title: TrimmedNonEmptyString })),
  ),
  html: Schema.optionalKey(Schema.NonEmptyString),
  files: Schema.optionalKey(Schema.Array(GuidePath)),
  status: Schema.Literals(["loading", "complete", "unavailable", "failed", "timeout"]),
  progress: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ stage: Schema.Literals(["checkout", "discover"]) }),
      Schema.Struct({
        stage: Schema.Literals(["render", "interactive"]),
        title: Schema.String,
        index: PositiveInt,
        total: PositiveInt,
      }),
    ]),
  ),
  typescriptApiUnavailable: Schema.optionalKey(Schema.Boolean),
  exports: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: GuidePath,
        added: Schema.Array(Schema.String),
        removed: Schema.Array(Schema.String),
      }),
    ),
  ),
  images: Schema.Array(
    Schema.Struct({
      projection: Schema.optionalKey(Schema.String),
      compatibility: Schema.optionalKey(
        Schema.Struct({
          breaking: Schema.Number,
          unknown: Schema.Number,
          additive: Schema.Number,
          compatible: Schema.Number,
        }),
      ),
      title: TrimmedNonEmptyString,
      paths: Schema.Array(GuidePath),
      png: Schema.NonEmptyString,
      width: PositiveInt,
      height: PositiveInt,
      changes: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            status: Schema.Literals(["added", "removed", "modified"]),
            compatibility: Schema.optionalKey(ProjectionCompatibility),
            entity: Schema.optionalKey(Schema.Boolean),
            id: Schema.String,
            label: Schema.String,
            previous: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    }),
  ),
});
export type ReviewGuideProjections = typeof ReviewGuideProjections.Type;

export const PullRequestReviewGuide = Schema.Struct({
  headSha: TrimmedNonEmptyString,
  generatedAt: IsoDateTime,
  modelSelection: ModelSelection,
  stops: Schema.Array(PullRequestReviewGuideStop),
  projections: Schema.optionalKey(ReviewGuideProjections),
});
export type PullRequestReviewGuide = typeof PullRequestReviewGuide.Type;

export const PullRequestReviewGuideRun = Schema.Union([
  Schema.TaggedStruct("Running", {
    headSha: TrimmedNonEmptyString,
    startedAt: IsoDateTime,
  }),
  Schema.TaggedStruct("Failed", {
    headSha: TrimmedNonEmptyString,
    failedAt: IsoDateTime,
    detail: TrimmedNonEmptyString,
  }),
]);
export type PullRequestReviewGuideRun = typeof PullRequestReviewGuideRun.Type;

export const PullRequestReviewGuideResult = Schema.Struct({
  guide: Schema.NullOr(PullRequestReviewGuide),
  run: Schema.NullOr(PullRequestReviewGuideRun),
  currentHeadSha: Schema.NullOr(TrimmedNonEmptyString),
});
export type PullRequestReviewGuideResult = typeof PullRequestReviewGuideResult.Type;
