import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon, PencilIcon, SquarePenIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useDroppable } from "@dnd-kit/core";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useUiStateStore } from "../../uiStateStore";
import {
  resolveSidebarFolderDot,
  resolveThreadLastVisitedAt,
  type SidebarWorkstreamFolder,
} from "../Sidebar.logic";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { sidebarFolderRowId } from "./SidebarProjectFolderHeader";
import { WorkstreamIcon } from "../workstreams/WorkstreamIcon";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg(", needs you", { $context: "workstream folder status, read after its name" }),
  failed: msg(", failed", { $context: "workstream folder status, read after its name" }),
  unread: msg(", done", { $context: "workstream folder status, read after its name" }),
  working: msg(", working", { $context: "workstream folder status, read after its name" }),
} as const;

export type SidebarWorkstreamFolderRef = Omit<
  SidebarWorkstreamFolder<EnvironmentThreadShell>,
  "threads"
>;

/**
 * A workstream folder in the Open section. It reads like a project folder: a trailing count and
 * chevron, with the count and a status dot only while it is closed, so a closed folder still says
 * when a hidden thread needs you.
 */
export const SidebarWorkstreamFolderHeader = memo(function SidebarWorkstreamFolderHeader(props: {
  folder: SidebarWorkstreamFolderRef;
  /** Set only while several environments are connected, since each keeps its own workstreams. */
  environmentLabel: string | null;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  /** A dragged thread would join this workstream if dropped now. */
  isDropTarget: boolean;
  onToggle: (folder: SidebarWorkstreamFolderRef) => void;
  onNewThread: (folder: SidebarWorkstreamFolderRef) => void;
  onEdit: (folder: SidebarWorkstreamFolderRef) => void;
  onContextMenu: (
    folder: SidebarWorkstreamFolderRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { folder, collapsed, hiddenThreads } = props;
  const rowId = sidebarFolderRowId(folder.key);
  // Dropping a thread on the header moves it into the workstream; the sidebar reads this id.
  const { setNodeRef: setDropRef } = useDroppable({ id: folder.key });
  const name = folder.workstream.name;
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = collapsed
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  return (
    <li
      ref={setDropRef}
      data-testid="sidebar-workstream-folder"
      data-drop-target={props.isDropTarget || undefined}
      className={cn(
        "group/project-folder relative mt-2 list-none rounded-(--control-radius) first:mt-0",
        props.isDropTarget && "bg-primary/10 ring-1 ring-primary/40 ring-inset",
      )}
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-expanded={!collapsed}
        onClick={() => props.onToggle(folder)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            folder,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <WorkstreamIcon
          environmentId={folder.environmentId}
          name={name}
          icon={folder.workstream.icon}
          className="text-sidebar-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90">
          {name}
          {props.environmentLabel ? (
            <span className="ms-2 text-xs font-normal text-sidebar-muted-foreground">
              {props.environmentLabel}
            </span>
          ) : null}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {collapsed && hiddenThreads.length > 0 ? (
          <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible">
            {hiddenThreads.length}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {/* Sits over the count, which hides on hover or focus, and left of the chevron. */}
      <span className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Edit {workstream}", { workstream: name })}
              onClick={() => props.onEdit(folder)}
            />
          }
          label={
            <>
              <T>
                Edit <Var>{name}</Var>
              </T>
            </>
          }
        >
          <PencilIcon aria-hidden />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("New thread in {workstream}", { workstream: name })}
              onClick={() => props.onNewThread(folder)}
            />
          }
          label={
            <>
              <T>
                New thread in <Var>{name}</Var>
              </T>
            </>
          }
        >
          <SquarePenIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
});
