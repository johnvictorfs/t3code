import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestAction } from "@t3tools/contracts/pullRequest";
import { type EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import * as Schema from "effect/Schema";
import {
  ChevronRightIcon,
  EyeIcon,
  LayersIcon,
  PenLineIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { useMessages } from "gt-react";
import { Fragment, useDeferredValue, type RefCallback } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Separator } from "../ui/separator";
import {
  pullRequestEntryKey,
  scorePullRequestMatch,
  type PullRequestGroup,
} from "./pullRequestList.logic";
import { PullRequestRow, type PullRequestRowTarget } from "./PullRequestRow";
import {
  PullRequestSpeedModeProvider,
  type PullRequestSpeedActionResult,
} from "./PullRequestSpeedActions";

const GROUP_ICONS: Record<string, LucideIcon> = {
  authored: PenLineIcon,
  reviewRequested: EyeIcon,
  others: UsersIcon,
};

const MATCHED_ELSEWHERE_SCORE = 10;
const FIRST_PAINT_ROWS = 24;
const CollapsedGroups = Schema.Array(Schema.String);

function firstPaintGroups(
  groups: ReadonlyArray<PullRequestGroup<EnvironmentPullRequestEntry>>,
  collapsed: readonly string[],
) {
  let left = FIRST_PAINT_ROWS;
  return groups.map((group) => {
    const hidden = group.label && collapsed.includes(group.key);
    const entries = hidden ? [] : group.entries.slice(0, left);
    left -= entries.length;
    return { ...group, entries };
  });
}

function PullRequestGroupHeader({
  group,
  count,
}: {
  group: { key: string; label: string };
  count: number;
}) {
  const resolve = useMessages();
  const Icon = GROUP_ICONS[group.key] ?? LayersIcon;
  return (
    <h2>
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-md px-3 py-1 text-xs font-medium text-muted-foreground/70 outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 group-aria-expanded:rotate-90" />
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">{resolve(group.label)}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground/50">{count}</span>
        <Separator className="min-w-2 flex-1" />
      </CollapsibleTrigger>
    </h2>
  );
}

export function PullRequestListGroups({
  groups,
  environmentLabels,
  query,
  selected,
  showProvider,
  statsRef,
  onSelect,
  onIntent,
  hostActionsOf,
  onActed,
  closingKeys,
  sweepingKeys,
  onCloseSweepStart,
}: {
  groups: ReadonlyArray<PullRequestGroup<EnvironmentPullRequestEntry>>;
  /** Only when rows come from more than one server, so each says which. */
  environmentLabels: ReadonlyMap<EnvironmentId, string> | null;
  query: string;
  selected: {
    readonly environmentId: string | undefined;
    readonly repository: string;
    readonly host: string | undefined;
    readonly number: number;
  } | null;
  showProvider: boolean;
  statsRef: RefCallback<HTMLDivElement>;
  onSelect: (entry: PullRequestRowTarget) => void;
  onIntent: (entry: PullRequestRowTarget | null) => void;
  hostActionsOf: (entry: EnvironmentPullRequestEntry) => ReadonlySet<PullRequestAction>;
  onActed: (result: PullRequestSpeedActionResult) => void;
  closingKeys: ReadonlySet<string>;
  sweepingKeys: ReadonlySet<string>;
  onCloseSweepStart: (entry: EnvironmentPullRequestEntry, event: PointerEvent) => void;
}) {
  const [collapsed, setCollapsed] = useLocalStorage(
    "t3code.pullRequests.collapsedGroups",
    [],
    CollapsedGroups,
  );
  // Every row mounts tooltips and actions; painting a first screenful before the rest keeps
  // opening the page from blocking on the whole list.
  const shownGroups = useDeferredValue(groups, firstPaintGroups(groups, collapsed));
  const counts = new Map(groups.map((group) => [group.key, group.entries.length]));
  return (
    <PullRequestSpeedModeProvider>
      <div className={cn("space-y-3", sweepingKeys.size > 0 && "**:pointer-events-none")}>
        {shownGroups.map((group) => (
          <Collapsible
            key={group.key}
            open={!group.label || !collapsed.includes(group.key)}
            onOpenChange={(open) => {
              setCollapsed((current) => {
                if (open) {
                  return current.filter((key) => key !== group.key);
                }
                return [...current, group.key];
              });
            }}
          >
            {group.label ? (
              <PullRequestGroupHeader
                group={group}
                count={counts.get(group.key) ?? group.entries.length}
              />
            ) : null}
            <CollapsiblePanel animate={false} className="overflow-visible">
              {group.entries.map((entry, index) => {
                const entryKey = pullRequestEntryKey(entry);
                const environmentLabel = environmentLabels?.get(entry.environmentId);
                return (
                  <Fragment key={entryKey}>
                    {index > 0 ? <Separator /> : null}
                    <PullRequestRow
                      statsKey={entryKey}
                      statsRef={statsRef}
                      entry={entry}
                      showProjectTitle
                      showProvider={showProvider}
                      {...(environmentLabel !== undefined ? { environmentLabel } : {})}
                      matchedElsewhere={
                        query.length > 0 &&
                        scorePullRequestMatch(entry, query) <= MATCHED_ELSEWHERE_SCORE
                      }
                      selected={
                        selected?.environmentId === entry.environmentId &&
                        selected.repository === entry.repository &&
                        selected.host?.toLowerCase() === entry.host.toLowerCase() &&
                        selected.number === entry.number
                      }
                      onSelect={onSelect}
                      onIntent={onIntent}
                      hostActions={hostActionsOf(entry)}
                      onActed={onActed}
                      closing={closingKeys.has(entryKey)}
                      sweeping={sweepingKeys.has(entryKey)}
                      onCloseSweepStart={onCloseSweepStart}
                    />
                  </Fragment>
                );
              })}
            </CollapsiblePanel>
          </Collapsible>
        ))}
      </div>
    </PullRequestSpeedModeProvider>
  );
}
