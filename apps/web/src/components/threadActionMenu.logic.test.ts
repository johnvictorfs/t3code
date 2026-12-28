import { WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts/ipc";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  parseWorkstreamAction,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});

describe("move to workstream", () => {
  const billing = WorkstreamId.make("billing");
  const search = WorkstreamId.make("search");
  const options = [
    { id: billing, name: "Billing" },
    { id: search, name: "Search" },
  ];
  const workstreamChildren = (workstreams: ThreadActionMenuState["workstreams"]) =>
    buildThreadActionMenuItems({ ...baseState, ...(workstreams ? { workstreams } : {}) }).find(
      (item) => item.id === "move-to-workstream",
    )?.children;

  it("is left out where the environment has no workstreams", () => {
    expect(workstreamChildren(undefined)).toBeUndefined();
  });

  it("marks the current workstream and offers new, without no-workstream, for an ungrouped thread", () => {
    expect(workstreamChildren({ currentId: null, options })).toEqual([
      { id: "workstream:billing", label: "Billing", checked: false },
      { id: "workstream:search", label: "Search", checked: false },
      { id: "workstream:new", label: "New workstream…", separatorBefore: true },
    ]);
  });

  it("offers no-workstream first for a thread that is in one", () => {
    const children = workstreamChildren({ currentId: search, options });
    expect(children?.map((child) => [child.id, child.checked])).toEqual([
      ["workstream:none", undefined],
      ["workstream:billing", false],
      ["workstream:search", true],
      ["workstream:new", undefined],
    ]);
  });

  it("disables the submenu without permission to operate", () => {
    const item = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      workstreams: { currentId: null, options },
    }).find((candidate) => candidate.id === "move-to-workstream");
    expect(item?.disabled).toBe(true);
    expect(item?.children?.every((child) => child.disabled)).toBe(true);
  });

  it("parses the picked workstream from an action", () => {
    expect(parseWorkstreamAction("workstream:billing")).toBe(billing);
    expect(parseWorkstreamAction("workstream:none")).toBeNull();
    expect(parseWorkstreamAction("workstream:new")).toBeNull();
    expect(parseWorkstreamAction("pin")).toBeNull();
  });
});
