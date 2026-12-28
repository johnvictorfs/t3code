import {
  createWorkstreamPatch,
  deleteWorkstreamPatch,
  reorderWorkstreamsPatch,
  updateWorkstreamPatch,
  listWorkstreams,
  type WorkstreamChanges,
  type WorkstreamEntry,
} from "@t3tools/client-runtime/state/workstreams";
import { type EnvironmentId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { type Workstreams } from "@t3tools/contracts/workstreams";
import { useAtomValue } from "@effect/atom-react";

import { randomUUID } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

const NO_WORKSTREAMS: Workstreams = {};

/** The workstreams one environment's server holds, keyed by id. Empty on a server that predates them. */
export function useEnvironmentWorkstreams(environmentId: EnvironmentId): Workstreams {
  return (
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.workstreams ?? NO_WORKSTREAMS
  );
}

/**
 * Edits one environment's workstreams. Each call sends the server only the entries it changes,
 * and resolves true when the server accepted the change. Failures are reported with a toast.
 */
export function useWorkstreamActions(environmentId: EnvironmentId) {
  const current = useEnvironmentWorkstreams(environmentId);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "workstream update");

  const send = async (patch: ServerSettingsPatch) => {
    const result = await updateSettings({ environmentId, input: { patch } });
    return result._tag === "Success";
  };

  return {
    /** Resolves the new workstream's id, or null when the server did not accept it. */
    create: async (name: string): Promise<WorkstreamId | null> => {
      const id = WorkstreamId.make(randomUUID());
      const accepted = await send(
        createWorkstreamPatch({ id, name, now: new Date().toISOString(), current }),
      );
      return accepted ? id : null;
    },
    update: (entry: WorkstreamEntry, changes: WorkstreamChanges) =>
      send(updateWorkstreamPatch(entry, changes)),
    archive: (entry: WorkstreamEntry) =>
      send(updateWorkstreamPatch(entry, { archivedAt: new Date().toISOString() })),
    unarchive: (entry: WorkstreamEntry) => send(updateWorkstreamPatch(entry, { archivedAt: null })),
    /** Threads keep their `workstreamId`; one that no longer resolves reads as ungrouped. */
    remove: (id: WorkstreamId) => send(deleteWorkstreamPatch(id)),
    /** Puts the active workstreams in the given order. */
    reorder: (orderedIds: ReadonlyArray<WorkstreamId>) =>
      send(reorderWorkstreamsPatch(orderedIds, current)),
    /** Brings a deleted workstream back as it was, so undo restores its threads too. */
    restore: (id: WorkstreamId, entry: WorkstreamEntry["workstream"]) =>
      send({ workstreams: { [id]: entry } }),
    active: listWorkstreams(current),
    archived: listWorkstreams(current, { archived: true }),
  };
}
