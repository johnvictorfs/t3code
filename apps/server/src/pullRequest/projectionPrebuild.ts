import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  lastViewerReview,
  pullRequestConversationThreads,
  PullRequestOperationError,
  type ProjectionJob,
  type PullRequestListCursors,
  type PullRequestListEntry,
  type PullRequestRef,
  type PullRequestActivity,
} from "@t3tools/contracts/pullRequest";
import { type ServerSettings } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HostPowerMonitor } from "../background/HostPowerMonitor.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import type { ServerSettingsService } from "../serverSettings.ts";
import type * as PullRequestReviewGuideService from "./PullRequestReviewGuideService.ts";
import type * as PullRequestService from "./PullRequestService.ts";

type Requests = Pick<
  PullRequestService.PullRequestService["Service"],
  "list" | "detail" | "activity"
>;
type Render = PullRequestReviewGuideService.PullRequestReviewGuideService["Service"]["projections"];
type Job = { -readonly [K in keyof ProjectionJob]: ProjectionJob[K] } & {
  files: string[];
  base: string;
};
type Cache = {
  configure: (hours: number, mib: number) => Effect.Effect<void>;
  size: () => number;
  has: (file: string) => boolean;
  expired: (file: string, now: number) => boolean;
};
const isOperationError = Schema.is(PullRequestOperationError);
const keyOf = (ref: PullRequestRef) =>
  JSON.stringify([ref.projectId, ref.host, ref.repository, ref.number]);

export function inboxState(
  activity: PullRequestActivity,
  viewer: string,
  head: string,
  author?: string,
) {
  const review = lastViewerReview(activity, viewer);
  let state: ProjectionJob["review"] = "reviewed";
  if (!review) {
    state = activity.commentsTruncated ? "unknown" : "unreviewed";
  } else if (review.reviewCommit && review.reviewCommit !== head) {
    state = "updated";
  }
  const me = viewer.toLowerCase();
  const unanswered = pullRequestConversationThreads(activity).filter((thread) => {
    const last = thread.comments.at(-1)?.author?.login.toLowerCase();
    if (thread.isResolved || !last || last === me || thread.nextCommentsCursor) {
      return false;
    }
    return (
      author?.toLowerCase() === me ||
      thread.comments.some((comment) => comment.author?.login.toLowerCase() === me)
    );
  }).length;
  return { review: state, unanswered };
}

export function makeProjectionSweep(requests: Requests, render: Render, cache?: Cache) {
  const jobs = new Map<string, Job>();
  let error: string | null = null;
  const retained = (files: string[]) => !cache || (files.length > 0 && files.every(cache.has));
  const sweep = Effect.fn("ProjectionPrebuild.sweep")(function* (
    projectIds: readonly ProjectId[],
    concurrency = 1,
    hours = 24,
    retriesOnly = false,
  ) {
    error = null;
    const now = yield* Clock.currentTimeMillis;
    const pending = new Map<string, PullRequestListEntry>();
    const seen = new Set<string>();
    const incomplete = new Set<ProjectId>();
    for (const projectId of projectIds) {
      yield* Effect.gen(function* () {
        let cursors: PullRequestListCursors | undefined;
        do {
          const page = yield* requests.list({
            projectId,
            state: "open",
            involvement: "all",
            filters: { draft: "hide" },
            limit: 100,
            cursors,
          });
          if (page.errors.length) {
            incomplete.add(projectId);
            error = "Could not list some pull requests.";
          }
          for (const entry of page.entries) {
            if (entry.projectId !== projectId || entry.state !== "open" || entry.isDraft) {
              continue;
            }
            const key = keyOf(entry);
            seen.add(key);
            const last = jobs.get(key);
            if (retriesOnly && last?.state !== "queued") {
              continue;
            }
            if (
              last &&
              last.updatedAt === entry.updatedAt &&
              last.base === entry.baseBranch &&
              last.state === "cached" &&
              !last.error &&
              last.lastSuccess !== null &&
              !last.files.some((file) => cache?.expired(file, now)) &&
              last.lastSuccess + Duration.toMillis(Duration.hours(hours)) > now
            ) {
              // Do not continuously rebuild a working set larger than the disk budget.
              continue;
            }
            pending.set(key, entry);
          }
          if (
            cursors &&
            Object.entries(page.nextCursors).every(([key, value]) => cursors?.[key] === value)
          ) {
            break;
          }
          cursors = page.nextCursors;
        } while (Object.keys(cursors).length > 0);
      }).pipe(
        Effect.catch((cause) => {
          incomplete.add(projectId);
          error = `Could not list pull requests: ${cause._tag}`;
          return Effect.logWarning(error);
        }),
      );
    }
    for (const [key, job] of jobs) {
      if (!seen.has(key) && !incomplete.has(job.projectId)) {
        jobs.delete(key);
      }
    }
    const entries = [...pending.values()].sort(
      (a, b) =>
        Number(b.viewerReviewRequested) - Number(a.viewerReviewRequested) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    const queue = entries.map((entry) => {
      const { projectId, host, repository, number, title, updatedAt, baseBranch } = entry;
      const previous = jobs.get(keyOf(entry));
      const job: Job = {
        projectId,
        host,
        repository,
        number,
        title,
        updatedAt,
        base: baseBranch,
        state: "queued",
        files: [],
        lastSuccess: previous?.lastSuccess ?? null,
        error: null,
        review: previous?.review ?? "unknown",
        unanswered: previous?.unanswered ?? 0,
      };
      jobs.set(keyOf(entry), job);
      return job;
    });
    yield* Effect.forEach(
      queue,
      (job) =>
        Effect.gen(function* () {
          job.state = "building";
          const { projectId, host, repository, number } = job;
          const ref = { projectId, host, repository, number };
          const detail = yield* requests.detail(ref);
          if (detail.state !== "open" || detail.isDraft) {
            jobs.delete(keyOf(job));
            return;
          }
          if (!detail.headSha) {
            job.state = "failed";
            job.error = "No head commit";
            return;
          }
          if (detail.viewer) {
            const activity = yield* requests.activity(ref).pipe(
              Effect.catch((cause) => {
                job.error = `Could not load reviews: ${cause._tag}`;
                return Effect.succeed(null);
              }),
            );
            if (activity) {
              Object.assign(
                job,
                inboxState(activity, detail.viewer, detail.headSha, detail.author?.login),
              );
            }
          }
          const input = { ...ref, headSha: detail.headSha, baseBranch: detail.baseBranch };
          const track = (file: string) => {
            job.files.push(file);
          };
          const result = yield* render(input, () => Effect.void, track);
          if (result.status !== "complete") {
            job.state = "failed";
            job.error = result.status;
            return;
          }
          for (const viewer of result.viewers ?? []) {
            yield* render({ ...input, viewerId: viewer.id }, () => Effect.void, track);
          }
          job.lastSuccess = yield* Clock.currentTimeMillis;
          job.state = "cached";
        }).pipe(
          Effect.catch((cause) => {
            job.state = "failed";
            job.error = isOperationError(cause) ? cause.detail : cause._tag;
            return Effect.logWarning("Could not prebuild PR projections", {
              number: job.number,
              error: cause._tag,
            });
          }),
        ),
      { concurrency, discard: true },
    );
  });
  return Object.assign(sweep, {
    jobs,
    snapshot: () => ({
      error,
      bytes: cache?.size() ?? 0,
      jobs: Array.from(jobs.values(), ({ files, base: _base, ...job }): ProjectionJob => {
        if (job.state === "cached" && !retained(files)) {
          return { ...job, state: "evicted" };
        }
        return job;
      }),
    }),
  });
}

export const startProjectionPrebuild = Effect.fn("ProjectionPrebuild.start")(function* (
  settings: Pick<ServerSettingsService["Service"], "getSettings" | "subscribeChanges">,
  projects: Pick<ProjectService.ProjectService["Service"], "listShells">,
  requests: Requests,
  render: Render,
  cache: Cache,
) {
  const changes = yield* settings.subscribeChanges;
  const monitor = Option.getOrUndefined(yield* Effect.serviceOption(HostPowerMonitor));
  const power = monitor
    ? Stream.concat(Stream.fromEffect(monitor.snapshot), monitor.streamChanges).pipe(
        Stream.map((value) => value.onBattery === "true"),
      )
    : Stream.make(false);
  const wake = yield* Queue.sliding<void>(1);
  const sweep = makeProjectionSweep(requests, render, cache);
  let paused = false;
  const config = (value: ServerSettings) => ({
    keys: value.projectionPrebuildRepositories,
    hours: value.projectionRetentionHours,
    mib: value.projectionCacheMiB,
    concurrency: value.projectionConcurrency,
    pause: value.projectionPauseOnBattery,
  });
  const settingsStream = Stream.concat(
    Stream.fromEffect(settings.getSettings).pipe(
      Stream.catch((cause) =>
        Stream.fromEffect(Effect.logWarning("Could not read projection settings", cause._tag)).pipe(
          Stream.drain,
        ),
      ),
    ),
    changes,
  );
  yield* forkParked(
    Stream.zipLatest(settingsStream.pipe(Stream.map(config)), power).pipe(
      Stream.map(([options, battery]) => ({ ...options, paused: options.pause && battery })),
      Stream.changesWith(
        (a, b) =>
          a.hours === b.hours &&
          a.mib === b.mib &&
          a.paused === b.paused &&
          a.concurrency === b.concurrency &&
          a.keys.length === b.keys.length &&
          a.keys.every((key, i) => key === b.keys[i]),
      ),
      Stream.switchMap((options) =>
        Stream.fromEffect(
          Effect.gen(function* () {
            paused = options.paused;
            for (const [key, job] of sweep.jobs) {
              if (!options.keys.includes(`${job.host}/${job.repository}`)) {
                sweep.jobs.delete(key);
              } else if (job.state === "building") {
                job.state = "queued";
              }
            }
            yield* cache.configure(options.hours, options.mib);
            if (paused || !options.keys.length) {
              return;
            }
            const pass = Effect.fn("ProjectionPrebuild.pass")(
              function* (retriesOnly: boolean) {
                const pending = new Set(options.keys);
                const ids: ProjectId[] = [];
                for (const project of yield* projects.listShells()) {
                  if (
                    project.repositoryIdentity &&
                    pending.delete(project.repositoryIdentity.canonicalKey)
                  ) {
                    ids.push(project.id);
                  }
                }
                yield* sweep(ids, options.concurrency, options.hours, retriesOnly);
              },
              Effect.catch((cause) =>
                Effect.logWarning("Could not read projection projects", cause._tag),
              ),
            );
            yield* pass(false);
            return yield* Effect.forever(
              Queue.take(wake).pipe(
                Effect.timeoutOption("5 minutes"),
                Effect.flatMap((signal) => pass(Option.isSome(signal))),
              ),
            );
          }),
        ),
      ),
      Stream.runDrain,
    ),
  );
  return {
    dashboard: Effect.sync(() => ({ ...sweep.snapshot(), paused })),
    retryProjection: Effect.fn("ProjectionPrebuild.retry")(function* (ref: PullRequestRef) {
      const job = sweep.jobs.get(keyOf(ref));
      if (!job || job.state === "building" || job.state === "queued") {
        return yield* new PullRequestOperationError({
          operation: "projections",
          detail: "This projection is unavailable or already building.",
        });
      }
      job.state = "queued";
      yield* Queue.offer(wake, undefined);
      return {};
    }),
  };
});
