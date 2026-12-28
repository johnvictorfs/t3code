import { WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { type Workstream, type Workstreams } from "@t3tools/contracts/workstreams";
import { describe, expect, it } from "vite-plus/test";

import {
  addWorkstreamResources,
  applyWorkstreamBrief,
  describeWorkstreamResource,
  splitWorkstreamContext,
  createWorkstreamPatch,
  deleteWorkstreamPatch,
  listWorkstreams,
  moveWorkstreamId,
  reorderWorkstreamsPatch,
  resolveFolderWorkstream,
  resolveThreadWorkstream,
  updateWorkstreamPatch,
} from "./workstreams.ts";

const billing = WorkstreamId.make("billing");
const search = WorkstreamId.make("search");
const old = WorkstreamId.make("old");

const make = (name: string, order: number, extra: Partial<Workstream> = {}): Workstream => ({
  name,
  order,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});

const workstreams: Workstreams = {
  [search]: make("Search", 1),
  [billing]: make("Billing", 0),
  [old]: make("Old", 2, { archivedAt: "2026-02-01T00:00:00.000Z" }),
};

describe("listWorkstreams", () => {
  it("sorts by order and hides archived ones by default", () => {
    expect(listWorkstreams(workstreams).map((entry) => entry.id)).toEqual([billing, search]);
  });

  it("lists only archived ones on request", () => {
    expect(listWorkstreams(workstreams, { archived: true }).map((entry) => entry.id)).toEqual([
      old,
    ]);
  });

  it("breaks order ties by creation time, then id", () => {
    const tied: Workstreams = {
      b: make("B", 0, { createdAt: "2026-01-02T00:00:00.000Z" }),
      a: make("A", 0, { createdAt: "2026-01-02T00:00:00.000Z" }),
      c: make("C", 0, { createdAt: "2026-01-01T00:00:00.000Z" }),
    } as Workstreams;
    expect(listWorkstreams(tied).map((entry) => entry.id)).toEqual(["c", "a", "b"]);
  });

  it("reads missing settings as empty", () => {
    expect(listWorkstreams(undefined)).toEqual([]);
  });
});

describe("resolveThreadWorkstream", () => {
  it("treats a thread with no workstream as ungrouped", () => {
    expect(resolveThreadWorkstream({}, workstreams)).toBeNull();
    expect(resolveThreadWorkstream({ workstreamId: null }, workstreams)).toBeNull();
  });

  it("treats an id the environment no longer has as ungrouped", () => {
    expect(
      resolveThreadWorkstream({ workstreamId: WorkstreamId.make("gone") }, workstreams),
    ).toBeNull();
  });

  it("keeps an archived workstream resolvable for the chip but out of the folders", () => {
    expect(resolveThreadWorkstream({ workstreamId: old }, workstreams)?.workstream.name).toBe(
      "Old",
    );
    expect(resolveFolderWorkstream({ workstreamId: old }, workstreams)).toBeNull();
    expect(resolveFolderWorkstream({ workstreamId: billing }, workstreams)?.id).toBe(billing);
  });
});

describe("patches", () => {
  it("appends a new workstream after the highest order", () => {
    const patch = createWorkstreamPatch({
      id: WorkstreamId.make("new"),
      name: "New",
      now: "2026-03-01T00:00:00.000Z",
      current: workstreams,
    });
    expect(patch.workstreams?.[WorkstreamId.make("new")]).toEqual({
      name: "New",
      order: 3,
      createdAt: "2026-03-01T00:00:00.000Z",
    });
  });

  it("starts the order at zero", () => {
    const patch = createWorkstreamPatch({
      id: billing,
      name: "Billing",
      now: "2026-03-01T00:00:00.000Z",
      current: {},
    });
    expect(patch.workstreams?.[billing]?.order).toBe(0);
  });

  it("sends the whole entry with the changes applied", () => {
    const entry = { id: billing, workstream: workstreams[billing]! };
    expect(updateWorkstreamPatch(entry, { brief: "Invoices only" }).workstreams).toEqual({
      [billing]: { ...workstreams[billing], brief: "Invoices only" },
    });
  });

  it("deletes with null", () => {
    expect(deleteWorkstreamPatch(billing).workstreams).toEqual({ [billing]: null });
  });

  it("rewrites only the orders that changed", () => {
    const patch = reorderWorkstreamsPatch([search, billing], workstreams);
    expect(patch.workstreams).toEqual({
      [search]: { ...workstreams[search], order: 0 },
      [billing]: { ...workstreams[billing], order: 1 },
    });
    expect(reorderWorkstreamsPatch([billing, search], workstreams).workstreams).toEqual({});
  });
});

describe("moveWorkstreamId", () => {
  it("moves an id to an index and clamps out of range", () => {
    expect(moveWorkstreamId([billing, search, old], old, 0)).toEqual([old, billing, search]);
    expect(moveWorkstreamId([billing, search, old], billing, 99)).toEqual([search, old, billing]);
  });
});

describe("applyWorkstreamBrief", () => {
  it("leaves the message alone without a brief", () => {
    expect(applyWorkstreamBrief(null, "hi")).toBe("hi");
    expect(applyWorkstreamBrief({ name: "Billing" }, "hi")).toBe("hi");
    expect(applyWorkstreamBrief({ name: "Billing", brief: "  \n" }, "hi")).toBe("hi");
  });

  it("puts a tagged block below the message that says the notes are not the task", () => {
    const sent = applyWorkstreamBrief({ name: "Billing", brief: "Invoices only" }, "fix it");
    expect(sent.startsWith('fix it\n\n<workstream_context name="Billing">\n')).toBe(true);
    expect(sent.endsWith("\n\nInvoices only\n</workstream_context>")).toBe(true);
    expect(sent).toContain("They are not the task");
  });
});

describe("workstream resources", () => {
  it("lists resources under the brief, or alone when there is no brief", () => {
    const resources = ["apps/web/src/billing", "https://github.com/acme/app/pull/12"];
    const both = applyWorkstreamBrief({ name: "Billing", brief: "Invoices only", resources }, "go");
    expect(both).toContain(
      "Invoices only\n\nRelated resources. Open one only if the request needs it.",
    );
    expect(both).toContain("\n- apps/web/src/billing\n- https://github.com/acme/app/pull/12\n<");
    const alone = applyWorkstreamBrief({ name: "Billing", resources: ["docs/plan.md"] }, "go");
    expect(alone).toContain("\n- docs/plan.md\n</workstream_context>");
    expect(applyWorkstreamBrief({ name: "Billing", resources: [] }, "go")).toBe("go");
  });

  it("tells pull requests, issues, links and paths apart", () => {
    expect(describeWorkstreamResource("https://github.com/acme/app/pull/12/files")).toEqual({
      kind: "pull-request",
      label: "acme/app#12",
      url: "https://github.com/acme/app/pull/12/files",
    });
    expect(describeWorkstreamResource("https://github.com/acme/app/issues/7").kind).toBe("issue");
    expect(describeWorkstreamResource("https://example.com/spec")).toEqual({
      kind: "link",
      label: "example.com/spec",
      url: "https://example.com/spec",
    });
    expect(describeWorkstreamResource("~/dev/app/src")).toEqual({
      kind: "path",
      label: "~/dev/app/src",
      url: null,
    });
  });

  it("adds one resource per pasted line, trimmed, without repeats, up to the limit", () => {
    expect(addWorkstreamResources(["a"], " b \n\na\nc", 10)).toEqual(["a", "b", "c"]);
    expect(addWorkstreamResources(["a"], "b\nc", 2)).toEqual(["a", "b"]);
  });
});

describe("splitWorkstreamContext", () => {
  it("leaves a message without a block alone", () => {
    expect(splitWorkstreamContext("just text")).toEqual({ text: "just text", context: null });
  });

  it("reads back what applyWorkstreamBrief added", () => {
    const brief = "Invoices only.\n\nKeep amounts in cents.";
    const resources = ["docs/plan.md", "https://github.com/acme/app/issues/7"];
    for (const workstream of [
      { name: "Billing", brief, resources },
      { name: "Billing", brief },
      { name: "Billing", resources },
    ]) {
      expect(splitWorkstreamContext(applyWorkstreamBrief(workstream, "fix it\n\nplease"))).toEqual({
        text: "fix it\n\nplease",
        context: {
          name: "Billing",
          brief: workstream.brief ?? "",
          resources: workstream.resources ?? [],
        },
      });
    }
  });

  it("keeps a quote in the name from breaking the block", () => {
    const sent = applyWorkstreamBrief({ name: 'The "big" one', brief: "b" }, "go");
    expect(splitWorkstreamContext(sent).context?.name).toBe("The 'big' one");
  });
});
