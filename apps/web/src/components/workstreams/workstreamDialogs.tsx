import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { WorkstreamDialog } from "./WorkstreamDialog";
import { WorkstreamsManagerDialog } from "./WorkstreamsManagerDialog";

interface WorkstreamDialogRequest {
  readonly environmentId: EnvironmentId;
  readonly workstreamId: WorkstreamId | null;
  readonly onCreated?: ((id: WorkstreamId) => void) | undefined;
}

// Hosted once in the sidebar so a dialog survives the menu or palette that opened it closing.
const workstreamDialogAtom = Atom.make<WorkstreamDialogRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("workstreams:dialog"),
);
const workstreamsManagerOpenAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("workstreams:manager-open"),
);

/** Opens the create dialog (`workstreamId: null`) or the edit dialog for one workstream. */
export function openWorkstreamDialog(input: WorkstreamDialogRequest): void {
  appAtomRegistry.set(workstreamDialogAtom, input);
}

export function openWorkstreamsManager(): void {
  appAtomRegistry.set(workstreamsManagerOpenAtom, true);
}

export function WorkstreamDialogHost() {
  const request = useAtomValue(workstreamDialogAtom);
  const managerOpen = useAtomValue(workstreamsManagerOpenAtom);
  return (
    <>
      {request === null ? null : (
        <WorkstreamDialog
          key={`${request.environmentId}:${request.workstreamId ?? "new"}`}
          environmentId={request.environmentId}
          workstreamId={request.workstreamId}
          open
          onCreated={request.onCreated}
          onOpenChange={(open) => {
            if (!open) {
              appAtomRegistry.set(workstreamDialogAtom, null);
            }
          }}
        />
      )}
      {managerOpen ? (
        <WorkstreamsManagerDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              appAtomRegistry.set(workstreamsManagerOpenAtom, false);
            }
          }}
        />
      ) : null}
    </>
  );
}
