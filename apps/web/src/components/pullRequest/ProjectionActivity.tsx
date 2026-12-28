import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectionJob } from "@t3tools/contracts/pullRequest";
import { useAtomValue } from "@effect/atom-react";
import { Atom, AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import type { PullRequestRowTarget } from "./PullRequestRow";

const dashboard = (environmentId: EnvironmentId) =>
  pullRequestEnvironment.projectionDashboard({ environmentId, input: {} });
const keyOf = ({
  host,
  repository,
  number,
}: Pick<ProjectionJob, "host" | "repository" | "number">) => `${host}/${repository}#${number}`;
const byRepository = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const data = AsyncResult.getOrElse(get(dashboard(environmentId)), () => null);
    return new Map(data?.jobs.map((job) => [keyOf(job), job]));
  }),
);

function Status({ state }: { state: ProjectionJob["state"] }) {
  const gt = useGT();
  const labels = {
    queued: gt`Queued`,
    building: gt`Building`,
    failed: gt`Failed`,
    cached: gt`Cached`,
    evicted: gt`Evicted`,
  };
  return (
    <span className={state === "failed" ? "text-destructive" : "text-muted-foreground"}>
      {labels[state]}
    </span>
  );
}

export function ProjectionBadge({
  entry,
}: {
  entry: PullRequestRowTarget & { updatedAt: string };
}) {
  const job = useAtomValue(byRepository(entry.environmentId), (map) => map.get(keyOf(entry)));
  return (
    <span className="inline-block w-16 truncate text-right text-2xs">
      {job && job.updatedAt === entry.updatedAt ? <Status state={job.state} /> : null}
    </span>
  );
}

export type ProjectionView = "list" | "inbox" | "activity";

export function ProjectionActivity({
  environmentId,
  label,
  view,
  onSelect,
}: {
  environmentId: EnvironmentId;
  label: string;
  view: ProjectionView;
  onSelect: (entry: PullRequestRowTarget) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(dashboard(environmentId));
  const retry = useAtomCommand(pullRequestEnvironment.retryProjection);
  const canRetry = useAtomValue(
    pullRequestEnvironment.retryProjection.permissionAtom(environmentId),
  );
  const data = query.data;
  const active = data?.jobs.some((job) => job.state === "queued" || job.state === "building");
  useLiveRefresh(query.refresh, {
    key: `projections:${environmentId}`,
    intervalMs: active ? 5000 : 30000,
  });
  if (view === "list") {
    return null;
  }
  if (!data) {
    return <p className="p-3 text-xs">{query.error ?? gt`Loading projections…`}</p>;
  }
  const inbox = view === "inbox";
  const jobs = data.jobs.filter((job) => !inbox || job.review !== "reviewed" || job.unanswered > 0);
  const last = Math.max(0, ...data.jobs.map((job) => job.lastSuccess ?? 0));
  return (
    <section className="space-y-2 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2 font-medium">
        {label}
        {!inbox ? <span>{(data.bytes / 1048576).toFixed(1)} MiB</span> : null}
        {!inbox && last ? (
          <span>
            {gt`Last successful build`}: {new Date(last).toLocaleString()}
          </span>
        ) : null}
        {data.paused ? <span>{gt`Paused on battery`}</span> : null}
      </div>
      {query.error || data.error ? <p role="alert">{query.error ?? data.error}</p> : null}
      {!jobs.length ? (
        <p className="text-muted-foreground">
          {data.jobs.length
            ? gt`No reviews need your attention.`
            : gt`No open PRs loaded. Select repositories in Source control settings.`}
        </p>
      ) : null}
      {jobs.map((job) => {
        const { projectId, host, repository, number } = job;
        const input = { projectId, host, repository, number };
        return (
          <div className="flex items-center gap-3 border-b border-border/50 py-2" key={keyOf(job)}>
            <button
              type="button"
              className="min-w-0 flex-1 text-left hover:underline"
              onClick={() => onSelect({ environmentId, ...input })}
            >
              <span className="block truncate font-medium">
                {repository} #{number} · {job.title}
              </span>
              <span className="flex flex-wrap gap-2 text-muted-foreground">
                {job.review === "unknown" ? gt`Review status unknown` : null}
                {job.review === "unreviewed" ? gt`Unreviewed` : null}
                {job.review === "updated" ? gt`New commits since review` : null}
                {job.unanswered > 0 ? (
                  <span>
                    {gt`Awaiting your reply`}: {job.unanswered}
                  </span>
                ) : null}
                {!inbox && job.lastSuccess ? (
                  <span>{new Date(job.lastSuccess).toLocaleString()}</span>
                ) : null}
              </span>
              {job.error ? (
                <span className="block break-words text-destructive">{job.error}</span>
              ) : null}
            </button>
            <Status state={job.state} />
            {!inbox &&
            canRetry &&
            (job.error || job.state === "evicted") &&
            job.state !== "building" &&
            job.state !== "queued" ? (
              <Button
                size="xs"
                variant="outline"
                onClick={async () => {
                  await retry({ environmentId, input });
                  query.refresh();
                }}
              >{gt`Retry`}</Button>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
