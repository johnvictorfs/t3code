import { type WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { type Workstream, type Workstreams } from "@t3tools/contracts/workstreams";

export interface WorkstreamEntry {
  readonly id: WorkstreamId;
  readonly workstream: Workstream;
}

const EMPTY_WORKSTREAMS: Workstreams = {};

function compareWorkstreams(left: WorkstreamEntry, right: WorkstreamEntry): number {
  return (
    left.workstream.order - right.workstream.order ||
    left.workstream.createdAt.localeCompare(right.workstream.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

function isArchived(workstream: Workstream): boolean {
  return workstream.archivedAt != null;
}

/** Workstreams in sidebar order. Archived ones are left out unless `archived` is true. */
export function listWorkstreams(
  workstreams: Workstreams | null | undefined,
  options?: { readonly archived?: boolean },
): ReadonlyArray<WorkstreamEntry> {
  const wantArchived = options?.archived === true;
  // Mobile's Hermes engine has no `toSorted`, and this module ships there.
  return Object.entries(workstreams ?? EMPTY_WORKSTREAMS)
    .map(([id, workstream]) => ({ id: id as WorkstreamId, workstream }))
    .filter((entry) => isArchived(entry.workstream) === wantArchived)
    .sort(compareWorkstreams);
}

/** The workstream a thread belongs to, or null when it has none or the id no longer resolves. */
export function resolveThreadWorkstream(
  thread: { readonly workstreamId?: WorkstreamId | null | undefined },
  workstreams: Workstreams | null | undefined,
): WorkstreamEntry | null {
  if (thread.workstreamId == null) return null;
  const workstream = workstreams?.[thread.workstreamId];
  return workstream === undefined ? null : { id: thread.workstreamId, workstream };
}

/**
 * Where a thread sits in the Open section. An archived workstream hides its folder, so its
 * threads read as ungrouped and fall back to their project folders.
 */
export function resolveFolderWorkstream(
  thread: { readonly workstreamId?: WorkstreamId | null | undefined },
  workstreams: Workstreams | null | undefined,
): WorkstreamEntry | null {
  const entry = resolveThreadWorkstream(thread, workstreams);
  return entry === null || isArchived(entry.workstream) ? null : entry;
}

function nextOrder(workstreams: Workstreams | null | undefined): number {
  const orders = Object.values(workstreams ?? EMPTY_WORKSTREAMS).map((entry) => entry.order);
  return orders.length === 0 ? 0 : Math.max(...orders) + 1;
}

export function createWorkstreamPatch(input: {
  readonly id: WorkstreamId;
  readonly name: string;
  readonly now: string;
  readonly current: Workstreams | null | undefined;
}): ServerSettingsPatch {
  return {
    workstreams: {
      [input.id]: {
        name: input.name,
        order: nextOrder(input.current),
        createdAt: input.now,
      },
    },
  };
}

export type WorkstreamChanges = Partial<
  Pick<Workstream, "name" | "icon" | "brief" | "resources" | "archivedAt">
>;

/** The server replaces an entry whole, so this sends the stored workstream with the changes applied. */
export function updateWorkstreamPatch(
  entry: WorkstreamEntry,
  changes: WorkstreamChanges,
): ServerSettingsPatch {
  return { workstreams: { [entry.id]: { ...entry.workstream, ...changes } } };
}

export function deleteWorkstreamPatch(id: WorkstreamId): ServerSettingsPatch {
  return { workstreams: { [id]: null } };
}

/** Rewrites `order` for the listed workstreams so they read top to bottom in the given order. */
export function reorderWorkstreamsPatch(
  orderedIds: ReadonlyArray<WorkstreamId>,
  current: Workstreams | null | undefined,
): ServerSettingsPatch {
  const entries: Record<string, Workstream> = {};
  orderedIds.forEach((id, index) => {
    const workstream = current?.[id];
    if (workstream !== undefined && workstream.order !== index) {
      entries[id] = { ...workstream, order: index };
    }
  });
  return { workstreams: entries };
}

/** Moves `id` to `index` among `orderedIds` and returns the new id order. */
export function moveWorkstreamId(
  orderedIds: ReadonlyArray<WorkstreamId>,
  id: WorkstreamId,
  index: number,
): ReadonlyArray<WorkstreamId> {
  const without = orderedIds.filter((candidate) => candidate !== id);
  const clamped = Math.max(0, Math.min(index, without.length));
  return [...without.slice(0, clamped), id, ...without.slice(clamped)];
}

export type WorkstreamResourceKind = "pull-request" | "issue" | "link" | "path";

export interface WorkstreamResourceInfo {
  readonly kind: WorkstreamResourceKind;
  /** Short text for a row: `owner/repo#12` for GitHub pull requests and issues, else the value. */
  readonly label: string;
  /** Set for links, so a row can open them. */
  readonly url: string | null;
}

const GITHUB_ITEM_PATTERN = /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/(pull|issues)\/(\d+)/;

/** Reads a resource as a GitHub pull request or issue, another link, or a file or folder path. */
export function describeWorkstreamResource(value: string): WorkstreamResourceInfo {
  const github = GITHUB_ITEM_PATTERN.exec(value);
  if (github !== null) {
    return {
      kind: github[2] === "pull" ? "pull-request" : "issue",
      label: `${github[1]}#${github[3]}`,
      url: value,
    };
  }
  if (/^https?:\/\//.test(value)) {
    return { kind: "link", label: value.replace(/^https?:\/\//, ""), url: value };
  }
  return { kind: "path", label: value, url: null };
}

/**
 * Adds what the user typed or pasted to the list: one resource per line, trimmed, without
 * repeats, and no more than `max` in total.
 */
export function addWorkstreamResources(
  current: ReadonlyArray<string>,
  input: string,
  max: number,
): ReadonlyArray<string> {
  const next = [...current];
  for (const line of input.split(/\r?\n/)) {
    const value = line.trim();
    if (value !== "" && !next.includes(value) && next.length < max) {
      next.push(value);
    }
  }
  return next;
}

export interface WorkstreamContext {
  readonly name: string;
  readonly brief: string;
  readonly resources: ReadonlyArray<string>;
}

const CONTEXT_TAG = "workstream_context";
// The block's wording is sent to the agent, so it stays English.
const RESOURCES_INTRO =
  "Related resources. Open one only if the request needs it. Paths may belong to a different repository than the one this thread runs in.";
const CONTEXT_BLOCK_PATTERN = new RegExp(
  `\\n\\n<${CONTEXT_TAG} name="([^"\\n]*)">\\n([\\s\\S]*)\\n</${CONTEXT_TAG}>\\s*$`,
);

/**
 * The brief and resources ride on the first message of a new thread, so they work on every
 * provider. They go after the user's text in a tagged block that says what it is: background for
 * a group of threads, not the task, with resources to open only when needed. Clients show the
 * block as a chip (`splitWorkstreamContext`). Editing a workstream does not change old threads.
 */
export function applyWorkstreamBrief(
  workstream: Pick<Workstream, "name" | "brief" | "resources"> | null | undefined,
  text: string,
): string {
  if (workstream == null) return text;
  const brief = workstream.brief?.trim() ?? "";
  const resources = workstream.resources ?? [];
  if (brief === "" && resources.length === 0) return text;
  // The name sits in an attribute, so a quote in it would end the attribute early.
  const name = workstream.name.replaceAll('"', "'");
  const paragraphs = [
    `This thread belongs to "${name}", a group of related threads. The notes below are standing background the user wrote for all of them. They are not the task: do what the message above asks, and use these only where they help.`,
  ];
  if (brief !== "") paragraphs.push(brief);
  if (resources.length > 0) {
    paragraphs.push([RESOURCES_INTRO, ...resources.map((resource) => `- ${resource}`)].join("\n"));
  }
  return `${text}\n\n<${CONTEXT_TAG} name="${name}">\n${paragraphs.join("\n\n")}\n</${CONTEXT_TAG}>`;
}

/**
 * Splits a first message into what the user typed and the workstream context that was added to
 * it, so a client can show the context as a chip instead of raw tags. `context` is null for a
 * message without one.
 */
export function splitWorkstreamContext(text: string): {
  readonly text: string;
  readonly context: WorkstreamContext | null;
} {
  const match = CONTEXT_BLOCK_PATTERN.exec(text);
  if (match === null) return { text, context: null };
  const name = match[1] ?? "";
  // The first paragraph is the note to the agent; the brief and resources follow it.
  const [, ...rest] = (match[2] ?? "").split("\n\n");
  const last = rest.at(-1);
  const hasResources = last !== undefined && last.startsWith(`${RESOURCES_INTRO}\n`);
  const resources = hasResources
    ? last
        .split("\n")
        .slice(1)
        .map((line) => line.replace(/^- /, ""))
    : [];
  const brief = (hasResources ? rest.slice(0, -1) : rest).join("\n\n");
  return { text: text.slice(0, match.index), context: { name, brief, resources } };
}
