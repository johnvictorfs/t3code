import { listWorkstreams } from "@t3tools/client-runtime/state/workstreams";
import type { EnvironmentId, WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { LayersIcon } from "lucide-react";
import { type MouseEvent as ReactMouseEvent } from "react";
import { T, useGT } from "gt-react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../composerDraftStore";
import { useEnvironmentWorkstreams } from "../hooks/useWorkstreams";
import { useServerConfigs } from "../state/entities";
import { ComposerSelectControl } from "./chat/ComposerControl";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { ComposerContextLabel } from "./ComposerContextLabel";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectValue,
} from "./ui/select";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { WorkstreamIcon } from "./workstreams/WorkstreamIcon";

const NO_WORKSTREAM = "none";

const stopContextMenuMouseDown = (event: ReactMouseEvent) => {
  if (event.button !== 0 || event.ctrlKey) {
    event.stopPropagation();
  }
};

/**
 * Picks the workstream a new thread joins when its draft is sent. Hidden where the draft's
 * environment has no workstreams to pick from, so the strip only grows when there is a choice.
 */
export function ComposerContextWorkstream(props: {
  environmentId: EnvironmentId;
  draftTarget: ComposerThreadTarget;
  onComposerFocusRequest?: (() => void) | undefined;
}) {
  const { environmentId, draftTarget, onComposerFocusRequest } = props;
  const gt = useGT();
  const composerMenuProps = useComposerMenuProps();
  const supportsWorkstreams =
    useServerConfigs().get(environmentId)?.environment.capabilities.workstreams === true;
  const workstreams = listWorkstreams(useEnvironmentWorkstreams(environmentId));
  const pickedId = useComposerDraftStore(
    (store) => store.getDraftThread(draftTarget)?.workstreamId,
  );
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);

  if (!supportsWorkstreams || workstreams.length === 0) {
    return null;
  }

  // A pick that was archived or deleted since reads as none, and is not sent.
  const picked = workstreams.find((entry) => entry.id === pickedId) ?? null;
  const items = [
    { value: NO_WORKSTREAM, label: gt`No workstream` },
    ...workstreams.map((entry) => ({ value: entry.id, label: entry.workstream.name })),
  ];

  return (
    <Select
      modal={false}
      value={picked?.id ?? NO_WORKSTREAM}
      onValueChange={(value: string | null) => {
        setDraftThreadContext(draftTarget, {
          workstreamId: value === null || value === NO_WORKSTREAM ? null : (value as WorkstreamId),
        });
        onComposerFocusRequest?.();
      }}
      items={items}
    >
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className="min-w-0 shrink"
            aria-label={gt`Workstream`}
            data-composer-context-control
            onMouseDownCapture={stopContextMenuMouseDown}
          />
        }
        label={<T>Workstream</T>}
      >
        {picked ? (
          <WorkstreamIcon
            environmentId={environmentId}
            name={picked.workstream.name}
            icon={picked.workstream.icon}
            className="size-3"
          />
        ) : (
          <LayersIcon aria-hidden className="size-3" />
        )}
        <ComposerContextLabel>
          <SelectValue />
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup alignItemWithTrigger={false} {...composerMenuProps}>
        <SelectGroup>
          <SelectGroupLabel>
            <T>Workstream</T>
          </SelectGroupLabel>
          <SelectItem value={NO_WORKSTREAM}>
            <span className="inline-flex items-center gap-1.5">
              <LayersIcon aria-hidden className="size-3" />
              {gt`No workstream`}
            </span>
          </SelectItem>
          {workstreams.map((entry) => (
            <SelectItem key={entry.id} value={entry.id}>
              <span className="inline-flex items-center gap-1.5">
                <WorkstreamIcon
                  environmentId={environmentId}
                  name={entry.workstream.name}
                  icon={entry.workstream.icon}
                  className="size-3"
                />
                {entry.workstream.name}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectPopup>
    </Select>
  );
}
