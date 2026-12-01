import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString, WorkstreamId } from "./baseSchemas.ts";
import { ProjectIconOverride } from "./project.ts";

export const WORKSTREAM_NAME_MAX_LENGTH = 64;
export const WORKSTREAM_BRIEF_MAX_LENGTH = 4000;
export const WORKSTREAM_RESOURCES_MAX = 30;
export const WORKSTREAM_RESOURCE_MAX_LENGTH = 500;

/**
 * A named group of threads that can span directory projects. Threads point at it with
 * `workstreamId`; deleting one is just removing the entry, and a thread whose id no longer
 * resolves reads as ungrouped.
 */
export const Workstream = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(WORKSTREAM_NAME_MAX_LENGTH)),
  icon: Schema.optionalKey(Schema.NullOr(ProjectIconOverride)),
  /** Added to the first message of each new thread started in the workstream. */
  brief: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(WORKSTREAM_BRIEF_MAX_LENGTH))),
  /** File or folder paths and links (pull requests, issues, docs) listed under the brief. */
  resources: Schema.optionalKey(
    Schema.Array(
      TrimmedNonEmptyString.check(Schema.isMaxLength(WORKSTREAM_RESOURCE_MAX_LENGTH)),
    ).check(Schema.isMaxLength(WORKSTREAM_RESOURCES_MAX)),
  ),
  /** Sorts ascending. A client appending a workstream picks the highest order plus one. */
  order: Schema.Number,
  /** Archived workstreams keep their threads but leave the sidebar folders. */
  archivedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
});
export type Workstream = typeof Workstream.Type;

export const Workstreams = Schema.Record(WorkstreamId, Workstream);
export type Workstreams = typeof Workstreams.Type;
