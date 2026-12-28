import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Workstreams } from "@t3tools/contracts/workstreams";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom, serverEnvironment } from "../state/server";

const NO_WORKSTREAMS: Workstreams = {};

/** False on a server that predates workstreams, where their controls stay hidden. */
export function readEnvironmentSupportsWorkstreams(environmentId: EnvironmentId): boolean {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .workstreams === true
  );
}

/** For event handlers; components read `useEnvironmentWorkstreams`. */
export function readEnvironmentWorkstreams(environmentId: EnvironmentId): Workstreams {
  return (
    appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.workstreams ??
    NO_WORKSTREAMS
  );
}
