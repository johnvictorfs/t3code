import {
  describeWorkstreamResource,
  type WorkstreamContext,
} from "@t3tools/client-runtime/state/workstreams";
import { ChevronDownIcon, LayersIcon } from "lucide-react";
import { T } from "gt-react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

/**
 * The workstream brief and resources a first message carried to the agent. Closed by default, so
 * the message reads as what the user typed; opening it shows exactly what the agent was told.
 */
export function WorkstreamContextChip({ context }: { readonly context: WorkstreamContext }) {
  // The bubble shrinks to fit its content, so a width floor here and a panel that claims no width
  // of its own keep the bubble the same width open or closed. Only the height animates.
  return (
    <div className="mt-2 min-w-80 max-w-full border-t border-border/60 pt-2 text-xs">
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-1.5 text-start text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <LayersIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="shrink-0">
            <T>Workstream context</T>
          </span>
          <span className="min-w-0 flex-1 truncate font-medium">{context.name}</span>
          <ChevronDownIcon
            aria-hidden
            className="size-3 shrink-0 transition-transform group-data-[panel-open]:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="flex w-0 min-w-full flex-col gap-2 pt-2 text-muted-foreground">
            {context.brief === "" ? null : (
              <p className="whitespace-pre-wrap break-words">{context.brief}</p>
            )}
            {context.resources.length === 0 ? null : (
              <ul className="flex flex-col gap-1">
                {context.resources.map((resource) => {
                  const info = describeWorkstreamResource(resource);
                  return (
                    <li key={resource} className="min-w-0 truncate">
                      {info.url === null ? (
                        <span className="font-mono">{info.label}</span>
                      ) : (
                        <a
                          href={info.url}
                          target="_blank"
                          rel="noreferrer"
                          className="underline-offset-2 hover:text-foreground hover:underline"
                        >
                          {info.label}
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
