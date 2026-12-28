import { EnvironmentId, ProjectId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { applyBriefToFirstMessage, startNewThreadInWorkstream } from "./chatThreadActions";

describe("workstream drafts", () => {
  const environmentId = EnvironmentId.make("environment-a");
  const workstreamId = WorkstreamId.make("billing");
  const projectRef = { environmentId, projectId: ProjectId.make("project-a") };

  it("opens a draft with the workstream preselected", async () => {
    const handleNewThread = vi.fn(async () => ({}));
    await expect(
      startNewThreadInWorkstream(handleNewThread, { environmentId, workstreamId, projectRef }),
    ).resolves.toBe(true);
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(projectRef, { workstreamId });
  });

  it("refuses a project from another environment, where the workstream does not exist", async () => {
    const handleNewThread = vi.fn(async () => ({}));
    await expect(
      startNewThreadInWorkstream(handleNewThread, {
        environmentId: EnvironmentId.make("environment-b"),
        workstreamId,
        projectRef,
      }),
    ).resolves.toBe(false);
    expect(handleNewThread).not.toHaveBeenCalled();
  });

  it("adds the brief below a first message, but not to a slash command", () => {
    const workstream = { name: "Billing", brief: "Use the shared ledger module." };
    const sent = applyBriefToFirstMessage(workstream, "Fix the rounding bug");
    expect(sent.startsWith('Fix the rounding bug\n\n<workstream_context name="Billing">')).toBe(
      true,
    );
    expect(sent).toContain("Use the shared ledger module.");
    expect(applyBriefToFirstMessage(workstream, "/review the diff")).toBe("/review the diff");
    expect(applyBriefToFirstMessage(null, "Fix the rounding bug")).toBe("Fix the rounding bug");
    expect(applyBriefToFirstMessage({ name: "Billing", brief: "  " }, "Hi")).toBe("Hi");
  });
});
