import { moveWorkstreamId, type WorkstreamEntry } from "@t3tools/client-runtime/state/workstreams";
import type { EnvironmentId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon } from "lucide-react";
import { T, part, plural, useGT } from "gt-react";
import { useState } from "react";

import { useWorkstreamActions } from "~/hooks/useWorkstreams";
import {
  useEnvironmentIdentities,
  useEnvironmentMachines,
  useConnectedEnvironmentIds,
} from "~/state/environments";
import { useServerConfigs, useQuietThreadShells } from "~/state/entities";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { WorkstreamDialog } from "./WorkstreamDialog";
import { WorkstreamIcon } from "./WorkstreamIcon";
import { openThreadCounts } from "./workstreams.logic";

type EditTarget = {
  readonly environmentId: EnvironmentId;
  readonly workstreamId: WorkstreamId | null;
};

export function WorkstreamsManagerDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const connectedIds = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  const identities = useEnvironmentIdentities();
  const machines = useEnvironmentMachines();
  const [editing, setEditing] = useState<EditTarget | null>(null);

  const environmentIds = connectedIds.filter(
    (environmentId) => configs.get(environmentId)?.environment.capabilities.workstreams === true,
  );
  const labelById = new Map(
    identities.map((identity) => [identity.environmentId, identity.label] as const),
  );
  const showEnvironmentLabels = environmentIds.length > 1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Workstreams</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Group threads from different projects. The order here is the order in the sidebar.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-6">
            {environmentIds.map((environmentId) => (
              <EnvironmentWorkstreams
                key={environmentId}
                environmentId={environmentId}
                label={showEnvironmentLabels ? (labelById.get(environmentId) ?? null) : null}
                machineKind={machines.get(environmentId) ?? "server"}
                onEdit={setEditing}
              />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            <T>Close</T>
          </Button>
        </DialogFooter>
        {editing === null ? null : (
          <WorkstreamDialog
            environmentId={editing.environmentId}
            workstreamId={editing.workstreamId}
            open
            onOpenChange={() => setEditing(null)}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function EnvironmentWorkstreams({
  environmentId,
  label,
  machineKind,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  /** Set only when more than one environment is listed. */
  readonly label: string | null;
  readonly machineKind: EnvironmentMachineKind;
  readonly onEdit: (target: EditTarget) => void;
}) {
  const gt = useGT();
  const actions = useWorkstreamActions(environmentId);
  const threads = useQuietThreadShells(false);
  const threadCounts = openThreadCounts(threads, environmentId);
  const activeIds = actions.active.map((entry) => entry.id);

  return (
    <section className="flex flex-col gap-2">
      {label === null ? null : (
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <EnvironmentMachineIcon aria-hidden kind={machineKind} className="size-4" />
          {label}
        </h3>
      )}
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-muted-foreground text-xs font-medium">
          <T context="workstream list heading">Active</T>
        </h4>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => onEdit({ environmentId, workstreamId: null })}
        >
          <PlusIcon aria-hidden />
          <T>New workstream</T>
        </Button>
      </div>
      {actions.active.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>No workstreams yet.</T>
        </p>
      ) : (
        <ul className="flex flex-col">
          {actions.active.map((entry, index) => (
            <li
              key={entry.id}
              className="flex min-h-9 items-center gap-2 rounded-lg px-2 py-1 hover:bg-accent/50"
            >
              <WorkstreamIcon
                environmentId={environmentId}
                name={entry.workstream.name}
                icon={entry.workstream.icon}
              />
              <span className="min-w-0 flex-1 truncate text-sm">{entry.workstream.name}</span>
              <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                {gt`${plural(
                  { count: threadCounts.get(entry.id) ?? 0 },
                  {
                    one: part`${{ count: threadCounts.get(entry.id) ?? 0 }} thread`,
                    other: part`${{ count: threadCounts.get(entry.id) ?? 0 }} threads`,
                  },
                )}`}
              </span>
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Move ${{ name: entry.workstream.name }} up`}
                    disabled={index === 0}
                    onClick={() =>
                      void actions.reorder(moveWorkstreamId(activeIds, entry.id, index - 1))
                    }
                  />
                }
                label={gt`Move up`}
              >
                <ArrowUpIcon aria-hidden />
              </SharedTooltipTrigger>
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Move ${{ name: entry.workstream.name }} down`}
                    disabled={index === activeIds.length - 1}
                    onClick={() =>
                      void actions.reorder(moveWorkstreamId(activeIds, entry.id, index + 1))
                    }
                  />
                }
                label={gt`Move down`}
              >
                <ArrowDownIcon aria-hidden />
              </SharedTooltipTrigger>
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Edit ${{ name: entry.workstream.name }}`}
                    onClick={() => onEdit({ environmentId, workstreamId: entry.id })}
                  />
                }
                label={gt`Edit`}
              >
                <PencilIcon aria-hidden />
              </SharedTooltipTrigger>
            </li>
          ))}
        </ul>
      )}
      {actions.archived.length === 0 ? null : (
        <ArchivedWorkstreams
          environmentId={environmentId}
          entries={actions.archived}
          onUnarchive={actions.unarchive}
        />
      )}
    </section>
  );
}

function ArchivedWorkstreams({
  environmentId,
  entries,
  onUnarchive,
}: {
  readonly environmentId: EnvironmentId;
  readonly entries: ReadonlyArray<WorkstreamEntry>;
  readonly onUnarchive: (entry: WorkstreamEntry) => Promise<boolean>;
}) {
  return (
    <>
      <h4 className="mt-2 text-muted-foreground text-xs font-medium">
        <T context="workstream list heading">Archived</T>
      </h4>
      <ul className="flex flex-col">
        {entries.map((entry) => (
          <li key={entry.id} className="flex min-h-9 items-center gap-2 rounded-lg px-2 py-1">
            <WorkstreamIcon
              environmentId={environmentId}
              name={entry.workstream.name}
              icon={entry.workstream.icon}
              className="opacity-60"
            />
            <span className="min-w-0 flex-1 truncate text-muted-foreground text-sm">
              {entry.workstream.name}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void onUnarchive(entry)}
            >
              <T>Unarchive</T>
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}
