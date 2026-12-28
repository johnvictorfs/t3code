import { listWorkstreams } from "@t3tools/client-runtime/state/workstreams";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type Workstream } from "@t3tools/contracts/workstreams";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const environmentA = EnvironmentId.make("environment-a");
const environmentB = EnvironmentId.make("environment-b");

const state = vi.hoisted(() => ({
  environments: [] as string[],
  workstreams: {} as Record<string, Record<string, unknown>>,
  reorder: vi.fn(),
  unarchive: vi.fn(),
}));

vi.mock(import("~/hooks/useWorkstreams"), () => ({
  useEnvironmentWorkstreams: ((id: string) => state.workstreams[id] ?? {}) as never,
  useWorkstreamActions: ((id: string) => ({
    reorder: state.reorder,
    unarchive: state.unarchive,
    active: listWorkstreams((state.workstreams[id] ?? {}) as never),
    archived: listWorkstreams((state.workstreams[id] ?? {}) as never, { archived: true }),
  })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: (() => state.environments) as never,
  useEnvironmentIdentities: (() => [
    { environmentId: "environment-a", label: "This machine" },
    { environmentId: "environment-b", label: "Build box" },
  ]) as never,
  useEnvironmentMachines: (() => new Map()) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() =>
    new Map(
      state.environments.map((id) => [
        id,
        { environment: { capabilities: { workstreams: true } } },
      ]),
    )) as never,
  useThreadShells: (() => [
    { environmentId: "environment-a", workstreamId: "alpha", archivedAt: null, pullRequests: [] },
    { environmentId: "environment-a", workstreamId: "alpha", archivedAt: null, pullRequests: [] },
  ]) as never,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { WorkstreamsManagerDialog } from "./WorkstreamsManagerDialog";

function workstream(name: string, order: number, archivedAt?: string): Workstream {
  return {
    name,
    order,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...(archivedAt === undefined ? {} : { archivedAt }),
  };
}

function setup(environments: string[]) {
  state.environments = environments;
  state.workstreams = {
    [environmentA]: {
      alpha: workstream("Alpha", 0),
      beta: workstream("Beta", 1),
      old: workstream("Old", 2, "2026-02-01T00:00:00.000Z"),
    },
    [environmentB]: { gamma: workstream("Gamma", 0) },
  };
  state.reorder.mockReset().mockResolvedValue(true);
  state.unarchive.mockReset().mockResolvedValue(true);
}

it("moves a workstream through the active order and unarchives archived ones", async () => {
  setup([environmentA]);
  await using _screen = await render(<WorkstreamsManagerDialog open onOpenChange={() => {}} />);

  await expect.element(page.getByText("2 threads")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Move Alpha up" })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Move Beta down" })).toBeDisabled();

  await page.getByRole("button", { name: "Move Alpha down" }).click();
  expect(state.reorder).toHaveBeenLastCalledWith(["beta", "alpha"]);
  await page.getByRole("button", { name: "Move Beta up" }).click();
  expect(state.reorder).toHaveBeenLastCalledWith(["beta", "alpha"]);

  await page.getByRole("button", { name: "Unarchive" }).click();
  expect(state.unarchive).toHaveBeenCalledExactlyOnceWith({
    id: "old",
    workstream: state.workstreams[environmentA]?.old,
  });
});

it("labels environments only when more than one is listed", async () => {
  setup([environmentA]);
  await using screen = await render(<WorkstreamsManagerDialog open onOpenChange={() => {}} />);
  expect(page.getByText("This machine").elements()).toHaveLength(0);

  setup([environmentA, environmentB]);
  await screen.rerender(<WorkstreamsManagerDialog open onOpenChange={() => {}} />);
  await expect.element(page.getByText("This machine")).toBeVisible();
  await expect.element(page.getByText("Build box")).toBeVisible();
  expect(page.getByRole("button", { name: "New workstream" }).elements()).toHaveLength(2);
});
