import { listWorkstreams } from "@t3tools/client-runtime/state/workstreams";
import { EnvironmentId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { type ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { type Workstream } from "@t3tools/contracts/workstreams";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  workstreams: {} as Record<string, unknown>,
  threads: [] as unknown[],
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  unarchive: vi.fn(),
  remove: vi.fn(),
  restore: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock(import("~/hooks/useWorkstreams"), () => ({
  useEnvironmentWorkstreams: (() => state.workstreams) as never,
  useWorkstreamActions: (() => ({
    create: state.create,
    update: state.update,
    archive: state.archive,
    unarchive: state.unarchive,
    remove: state.remove,
    restore: state.restore,
    reorder: vi.fn(),
    active: listWorkstreams(state.workstreams as never),
    archived: listWorkstreams(state.workstreams as never, { archived: true }),
  })) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useThreadShells: (() => state.threads) as never,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: state.addToast } as never };
});

import "~/index.css";
import { render } from "../../../test/render";
import { WorkstreamDialog } from "./WorkstreamDialog";

const environmentId = EnvironmentId.make("environment");
const id = WorkstreamId.make("billing");
const stored: Workstream = {
  name: "Billing",
  brief: "Use the v2 API.",
  order: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function setup(workstream: Workstream | null = stored) {
  state.workstreams = workstream === null ? {} : { [id]: workstream };
  state.threads = [];
  state.create.mockReset().mockResolvedValue(WorkstreamId.make("created"));
  for (const action of [
    state.update,
    state.archive,
    state.unarchive,
    state.remove,
    state.restore,
  ]) {
    action.mockReset().mockResolvedValue(true);
  }
  state.addToast.mockReset();
  return { onOpenChange: vi.fn(), onCreated: vi.fn() };
}

function pullRequest(number: number): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "acme/app",
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    source: "manual",
    linkedAt: "2026-01-01T00:00:00.000Z",
    snapshot: {
      state: "open",
      title: `Fix invoices ${number}`,
      headBranch: "fix",
      baseBranch: "main",
      isDraft: false,
      updatedAt: "2026-02-01T00:00:00.000Z",
      syncedAt: "2026-02-01T00:00:00.000Z",
    },
    stack: null,
  };
}

const name = () => page.getByRole("textbox", { name: "Name" });

it("creates a workstream from just a name and reports its id", async () => {
  const handlers = setup(null);
  await using _screen = await render(
    <WorkstreamDialog environmentId={environmentId} workstreamId={null} open {...handlers} />,
  );

  await name().fill("  Search rewrite ");
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() => expect(handlers.onCreated).toHaveBeenCalledWith("created"));
  expect(state.create).toHaveBeenCalledExactlyOnceWith("Search rewrite");
  expect(handlers.onOpenChange).toHaveBeenCalledWith(false);
});

it("saves only the fields that changed", async () => {
  const handlers = setup();
  await using _screen = await render(
    <WorkstreamDialog environmentId={environmentId} workstreamId={id} open {...handlers} />,
  );
  const save = page.getByRole("button", { name: "Save" });
  await expect.element(save).toBeDisabled();

  await page.getByRole("textbox", { name: "Brief" }).fill("Use the v3 API.");
  await save.click();

  await vi.waitFor(() => expect(handlers.onOpenChange).toHaveBeenCalledWith(false));
  expect(state.update).toHaveBeenCalledExactlyOnceWith(
    { id, workstream: stored },
    { brief: "Use the v3 API." },
  );
});

it("lists each linked pull request once", async () => {
  const handlers = setup();
  state.threads = [
    { environmentId, workstreamId: id, archivedAt: null, pullRequests: [pullRequest(1)] },
    {
      environmentId,
      workstreamId: id,
      archivedAt: null,
      pullRequests: [pullRequest(1), pullRequest(2)],
    },
  ];
  await using _screen = await render(
    <WorkstreamDialog environmentId={environmentId} workstreamId={id} open {...handlers} />,
  );

  await expect.element(page.getByRole("link", { name: /Fix invoices 1/ })).toBeVisible();
  await expect.element(page.getByRole("link", { name: /Fix invoices 2/ })).toBeVisible();
  expect(page.getByRole("link").elements()).toHaveLength(2);
});

it("deletes the workstream and restores the same entry from the undo toast", async () => {
  const handlers = setup();
  await using _screen = await render(
    <WorkstreamDialog environmentId={environmentId} workstreamId={id} open {...handlers} />,
  );

  await page.getByRole("button", { name: "Delete" }).click();

  await vi.waitFor(() => expect(state.addToast).toHaveBeenCalledOnce());
  expect(state.remove).toHaveBeenCalledExactlyOnceWith(id);
  const toast = state.addToast.mock.calls[0]?.[0];
  expect(toast.title).toBe("Workstream deleted");
  toast.actionProps.onClick();
  expect(state.restore).toHaveBeenCalledExactlyOnceWith(id, stored);
});

it("archives with an undo toast and unarchives an archived workstream", async () => {
  const handlers = setup();
  await using screen = await render(
    <WorkstreamDialog environmentId={environmentId} workstreamId={id} open {...handlers} />,
  );

  await page.getByRole("button", { name: "Archive" }).click();

  await vi.waitFor(() => expect(state.addToast).toHaveBeenCalledOnce());
  expect(state.archive).toHaveBeenCalledExactlyOnceWith({ id, workstream: stored });
  state.addToast.mock.calls[0]?.[0].actionProps.onClick();
  expect(state.unarchive).toHaveBeenCalledExactlyOnceWith({ id, workstream: stored });

  const archived = { ...stored, archivedAt: "2026-03-01T00:00:00.000Z" };
  setup(archived);
  await screen.rerender(
    <WorkstreamDialog environmentId={environmentId} workstreamId={id} open {...handlers} />,
  );
  await page.getByRole("button", { name: "Unarchive" }).click();
  await vi.waitFor(() =>
    expect(state.unarchive).toHaveBeenCalledExactlyOnceWith({ id, workstream: archived }),
  );
  expect(state.addToast).not.toHaveBeenCalled();
});
