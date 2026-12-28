import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { WorkstreamChanges } from "@t3tools/client-runtime/state/workstreams";
import type { EnvironmentId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import type { Workstream } from "@t3tools/contracts/workstreams";
import {
  threadPullRequestUpdatedAtMs,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";

type WorkstreamThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "workstreamId" | "archivedAt" | "pullRequests"
>;

/** Every pull request linked from a thread in the workstream, once per URL, newest first. */
export function workstreamPullRequests(
  threads: ReadonlyArray<WorkstreamThread>,
  environmentId: EnvironmentId,
  workstreamId: WorkstreamId,
): ReadonlyArray<ThreadPullRequestLink> {
  const byUrl = new Map<string, ThreadPullRequestLink>();
  for (const thread of threads) {
    if (thread.environmentId !== environmentId || thread.workstreamId !== workstreamId) {
      continue;
    }
    for (const link of visibleThreadPullRequests(thread.pullRequests)) {
      const known = byUrl.get(link.url);
      if (
        known === undefined ||
        threadPullRequestUpdatedAtMs(link) > threadPullRequestUpdatedAtMs(known)
      ) {
        byUrl.set(link.url, link);
      }
    }
  }
  return [...byUrl.values()].toSorted(
    (left, right) => threadPullRequestUpdatedAtMs(right) - threadPullRequestUpdatedAtMs(left),
  );
}

/** How many open (not archived) threads each workstream of one environment holds. */
export function openThreadCounts(
  threads: ReadonlyArray<WorkstreamThread>,
  environmentId: EnvironmentId,
): ReadonlyMap<WorkstreamId, number> {
  const counts = new Map<WorkstreamId, number>();
  for (const thread of threads) {
    if (thread.environmentId !== environmentId || thread.archivedAt !== null) {
      continue;
    }
    if (thread.workstreamId == null) {
      continue;
    }
    counts.set(thread.workstreamId, (counts.get(thread.workstreamId) ?? 0) + 1);
  }
  return counts;
}

type MutableWorkstreamChanges = {
  -readonly [Key in keyof WorkstreamChanges]: WorkstreamChanges[Key];
};

/** Only the fields the draft changed, so a save never rewrites what the user left alone. */
export function workstreamChanges(
  workstream: Pick<Workstream, "name" | "brief" | "resources">,
  draft: {
    readonly name: string;
    readonly brief: string;
    readonly resources: ReadonlyArray<string>;
    readonly icon: ProjectIconOverride | null;
    readonly iconChanged: boolean;
  },
): WorkstreamChanges {
  const changes: MutableWorkstreamChanges = {};
  const name = draft.name.trim();
  if (name !== workstream.name) {
    changes.name = name;
  }
  if (draft.brief !== (workstream.brief ?? "")) {
    changes.brief = draft.brief;
  }
  const stored = workstream.resources ?? [];
  if (
    draft.resources.length !== stored.length ||
    draft.resources.some((resource, index) => resource !== stored[index])
  ) {
    changes.resources = draft.resources;
  }
  if (draft.iconChanged) {
    changes.icon = draft.icon;
  }
  return changes;
}
