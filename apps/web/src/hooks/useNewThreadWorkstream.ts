import { resolveFolderWorkstream } from "@t3tools/client-runtime/state/workstreams";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { DraftSessionState } from "../composerDraftStore";
import { useEnvironmentWorkstreams } from "./useWorkstreams";

/**
 * The workstream a draft's thread joins when it is sent. A pick that was archived or deleted
 * since reads as none.
 */
export function useNewThreadWorkstream(
  environmentId: EnvironmentId,
  draftThread: Pick<DraftSessionState, "workstreamId"> | null,
) {
  const workstreams = useEnvironmentWorkstreams(environmentId);
  const entry = resolveFolderWorkstream({ workstreamId: draftThread?.workstreamId }, workstreams);

  return {
    workstream: entry?.workstream ?? null,
    /** Sent with the launch, so the thread is born in the workstream. */
    workstreamId: entry?.id ?? null,
  };
}
