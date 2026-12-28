import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import { LayersIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { ProjectFavicon } from "../ProjectFavicon";

/** A workstream's chosen icon, or a default one when it has none. Uses the project icon renderer. */
export function WorkstreamIcon({
  environmentId,
  name,
  icon,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly icon: ProjectIconOverride | null | undefined;
  readonly className?: string | undefined;
}) {
  if (icon == null) {
    return <LayersIcon aria-hidden className={cn("size-4 shrink-0 text-icon-muted", className)} />;
  }
  return (
    <ProjectFavicon
      project={{
        environmentId,
        workspaceRoot: "",
        title: name,
        faviconPath: null,
        projectIcon: icon,
      }}
      className={cn("size-4", className)}
    />
  );
}
