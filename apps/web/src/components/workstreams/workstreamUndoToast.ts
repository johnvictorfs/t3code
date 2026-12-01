import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { stackedThreadToast, toastManager } from "../ui/toast";

const UNDO_TOAST_TIMEOUT_MS = 8_000;

/** A toast for a workstream change that can be undone. Clicking Undo also closes it. */
export function showWorkstreamUndoToast(input: {
  readonly title: string;
  readonly workstreamName: string;
  readonly onUndo: () => void;
}): void {
  const id = toastManager.add(
    stackedThreadToast({
      type: "success",
      title: input.title,
      description: input.workstreamName,
      timeout: UNDO_TOAST_TIMEOUT_MS,
      actionProps: {
        children: m(msg("Undo")),
        onClick: () => {
          toastManager.close(id);
          input.onUndo();
        },
      },
    }),
  );
}
