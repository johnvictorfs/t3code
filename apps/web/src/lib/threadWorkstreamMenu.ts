import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  listWorkstreams,
  resolveThreadWorkstream,
} from "@t3tools/client-runtime/state/workstreams";
import type { EnvironmentId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";

import { openWorkstreamDialog } from "../components/workstreams/workstreamDialogs";
import {
  parseWorkstreamAction,
  type ThreadActionMenuState,
} from "../components/threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  readEnvironmentSupportsWorkstreams,
  readEnvironmentWorkstreams,
} from "./workstreamSupport";

/**
 * The thread menu's "Move to workstream" state, or undefined where the thread's environment has
 * no workstreams. A thread in an archived workstream still counts as in one, so it can be moved out.
 */
export function readThreadWorkstreamMenuState(input: {
  readonly environmentId: EnvironmentId;
  readonly workstreamId: WorkstreamId | null | undefined;
}): ThreadActionMenuState["workstreams"] {
  if (!readEnvironmentSupportsWorkstreams(input.environmentId)) {
    return undefined;
  }
  const workstreams = readEnvironmentWorkstreams(input.environmentId);
  return {
    currentId:
      resolveThreadWorkstream({ workstreamId: input.workstreamId }, workstreams)?.id ?? null,
    options: listWorkstreams(workstreams).map((entry) => ({
      id: entry.id,
      name: entry.workstream.name,
    })),
  };
}

/** Toasts a failed move into or out of a workstream. Interrupted and successful moves stay quiet. */
async function reportWorkstreamMoveFailure(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) {
    return;
  }
  const m = await getMessages();
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Failed to move thread to workstream")),
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
    }),
  );
}

/** True for every action the "Move to workstream" submenu can return. */
export function isThreadWorkstreamAction(action: string): boolean {
  return action.startsWith("workstream:");
}

/** Runs a "Move to workstream" action for a thread. Failures are reported with a toast. */
export async function runThreadWorkstreamAction(input: {
  readonly action: string;
  readonly threadRef: ScopedThreadRef;
  readonly setThreadWorkstream: (
    threadRef: ScopedThreadRef,
    workstreamId: WorkstreamId | null,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<void> {
  const { action, threadRef, setThreadWorkstream } = input;
  const move = async (workstreamId: WorkstreamId | null) => {
    await reportWorkstreamMoveFailure(await setThreadWorkstream(threadRef, workstreamId));
  };

  if (action === "workstream:new") {
    openWorkstreamDialog({
      environmentId: threadRef.environmentId,
      workstreamId: null,
      onCreated: (id) => void move(id),
    });
    return;
  }
  await move(parseWorkstreamAction(action));
}
