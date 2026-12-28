import { EnvironmentId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { type ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "vite-plus/test";

import { openThreadCounts, workstreamChanges, workstreamPullRequests } from "./workstreams.logic";

const environmentId = EnvironmentId.make("environment-a");
const otherEnvironmentId = EnvironmentId.make("environment-b");
const billing = WorkstreamId.make("billing");
const search = WorkstreamId.make("search");

function link(number: number, updatedAt: string | null): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "acme/app",
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    source: "manual",
    linkedAt: "2026-01-01T00:00:00.000Z",
    snapshot:
      updatedAt === null
        ? null
        : {
            state: "open",
            title: `PR ${number}`,
            headBranch: `branch-${number}`,
            baseBranch: "main",
            isDraft: false,
            updatedAt,
            syncedAt: updatedAt,
          },
    stack: null,
  };
}

function thread(input: {
  environmentId?: EnvironmentId;
  workstreamId?: WorkstreamId | null;
  archivedAt?: string | null;
  pullRequests?: ReadonlyArray<ThreadPullRequestLink>;
}) {
  return {
    environmentId: input.environmentId ?? environmentId,
    workstreamId: input.workstreamId ?? null,
    archivedAt: input.archivedAt ?? null,
    pullRequests: input.pullRequests ?? [],
  };
}

describe("workstreamPullRequests", () => {
  it("lists each pull request once, newest first, for threads in the workstream only", () => {
    const stale = link(1, "2026-01-02T00:00:00.000Z");
    const fresh = link(1, "2026-03-01T00:00:00.000Z");
    const middle = link(2, "2026-02-01T00:00:00.000Z");
    const threads = [
      thread({ workstreamId: billing, pullRequests: [stale, middle] }),
      thread({ workstreamId: billing, pullRequests: [fresh] }),
      thread({ workstreamId: search, pullRequests: [link(3, "2026-04-01T00:00:00.000Z")] }),
      thread({
        environmentId: otherEnvironmentId,
        workstreamId: billing,
        pullRequests: [link(4, "2026-05-01T00:00:00.000Z")],
      }),
      thread({ pullRequests: [link(5, "2026-06-01T00:00:00.000Z")] }),
    ];

    expect(workstreamPullRequests(threads, environmentId, billing)).toEqual([fresh, middle]);
  });

  it("leaves out pull requests a stack dismissed", () => {
    const dismissed = { ...link(7, null), source: "stack-dismissed" as const };
    const threads = [thread({ workstreamId: billing, pullRequests: [dismissed, link(8, null)] })];

    expect(workstreamPullRequests(threads, environmentId, billing).map((pr) => pr.number)).toEqual([
      8,
    ]);
  });
});

describe("openThreadCounts", () => {
  it("counts open threads per workstream of one environment", () => {
    const threads = [
      thread({ workstreamId: billing }),
      thread({ workstreamId: billing }),
      thread({ workstreamId: billing, archivedAt: "2026-01-01T00:00:00.000Z" }),
      thread({ workstreamId: search }),
      thread({}),
      thread({ environmentId: otherEnvironmentId, workstreamId: billing }),
    ];

    expect(openThreadCounts(threads, environmentId)).toEqual(
      new Map([
        [billing, 2],
        [search, 1],
      ]),
    );
  });
});

describe("workstreamChanges", () => {
  const stored = { name: "Billing", brief: "Use the v2 API." };
  const unchanged = {
    name: "Billing",
    brief: "Use the v2 API.",
    resources: [],
    icon: null,
    iconChanged: false,
  };

  it("is empty when nothing changed, even if the name only gained spaces", () => {
    expect(workstreamChanges(stored, unchanged)).toEqual({});
    expect(workstreamChanges(stored, { ...unchanged, name: "  Billing " })).toEqual({});
  });

  it("includes only the fields that changed", () => {
    expect(workstreamChanges(stored, { ...unchanged, name: " Payments " })).toEqual({
      name: "Payments",
    });
    expect(workstreamChanges(stored, { ...unchanged, brief: "" })).toEqual({ brief: "" });
    expect(workstreamChanges(stored, { ...unchanged, iconChanged: true })).toEqual({ icon: null });
    expect(workstreamChanges(stored, { ...unchanged, resources: ["docs/plan.md"] })).toEqual({
      resources: ["docs/plan.md"],
    });
  });
});
