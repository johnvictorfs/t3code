import {
  addWorkstreamResources,
  describeWorkstreamResource,
  type WorkstreamEntry,
  type WorkstreamResourceKind,
} from "@t3tools/client-runtime/state/workstreams";
import {
  CircleDotIcon,
  FileIcon,
  FolderIcon,
  LinkIcon,
  type LucideIcon,
  XIcon,
} from "lucide-react";
import { type EnvironmentId, type WorkstreamId } from "@t3tools/contracts/baseSchemas";
import { type ProjectIconOverride } from "@t3tools/contracts/project";
import { type ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import {
  WORKSTREAM_BRIEF_MAX_LENGTH,
  WORKSTREAM_NAME_MAX_LENGTH,
  WORKSTREAM_RESOURCE_MAX_LENGTH,
  WORKSTREAM_RESOURCES_MAX,
} from "@t3tools/contracts/workstreams";
import { msg, T, useGT, useMessages } from "gt-react";
import { lazy, Suspense, useId, useRef, useState, type RefObject } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentWorkstreams, useWorkstreamActions } from "~/hooks/useWorkstreams";
import { useQuietThreadShells } from "~/state/entities";
import {
  PULL_REQUEST_ROW_CLASS,
  PULL_REQUEST_ROW_NUMBER_CLASS,
} from "../pullRequest/PullRequestListRow";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { PullRequestStateGlyph } from "../pullRequest/pullRequestPresentation";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { WorkstreamIcon } from "./WorkstreamIcon";
import { workstreamChanges, workstreamPullRequests } from "./workstreams.logic";
import { showWorkstreamUndoToast } from "./workstreamUndoToast";

// The icon picker pulls in every lucide icon, so it loads only when someone opens it.
const ProjectIconPickerDialog = lazy(() =>
  import("../settings/ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

interface WorkstreamDialogProps {
  readonly environmentId: EnvironmentId;
  /** `null` creates a new workstream. */
  readonly workstreamId: WorkstreamId | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: ((id: WorkstreamId) => void) | undefined;
}

export function WorkstreamDialog(props: WorkstreamDialogProps) {
  const nameRef = useRef<HTMLInputElement>(null);
  const workstreams = useEnvironmentWorkstreams(props.environmentId);
  const workstream = props.workstreamId === null ? undefined : workstreams[props.workstreamId];
  const entry: WorkstreamEntry | null =
    props.workstreamId === null || workstream === undefined
      ? null
      : { id: props.workstreamId, workstream };
  // A workstream that vanished (deleted elsewhere) has nothing left to edit.
  const editingMissing = props.workstreamId !== null && entry === null;

  return (
    <Dialog open={props.open && !editingMissing} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg" initialFocus={nameRef}>
        {entry === null ? (
          <CreateWorkstreamBody
            environmentId={props.environmentId}
            nameRef={nameRef}
            onClose={() => props.onOpenChange(false)}
            onCreated={props.onCreated}
          />
        ) : (
          <EditWorkstreamBody
            environmentId={props.environmentId}
            nameRef={nameRef}
            entry={entry}
            onClose={() => props.onOpenChange(false)}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function CreateWorkstreamBody({
  environmentId,
  nameRef,
  onClose,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly nameRef: RefObject<HTMLInputElement | null>;
  readonly onClose: () => void;
  readonly onCreated: ((id: WorkstreamId) => void) | undefined;
}) {
  const gt = useGT();
  const actions = useWorkstreamActions(environmentId);
  const nameId = useId();
  const submittingRef = useRef(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const trimmedName = name.trim();

  const create = async () => {
    if (submittingRef.current || trimmedName === "") {
      return;
    }
    submittingRef.current = true;
    setPending(true);
    const id = await actions.create(trimmedName);
    submittingRef.current = false;
    setPending(false);
    if (id === null) {
      return;
    }
    onCreated?.(id);
    onClose();
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>New workstream</T>
        </DialogTitle>
        <DialogDescription>
          <T>Group threads from different projects under one name.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-2">
          <Label htmlFor={nameId}>
            <T>Name</T>
          </Label>
          <Input
            id={nameId}
            ref={nameRef}
            maxLength={WORKSTREAM_NAME_MAX_LENGTH}
            placeholder={gt`Billing migration`}
            value={name}
            readOnly={pending}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={pending || trimmedName === ""}>
          <T context="verb, button">Create</T>
        </Button>
      </DialogFooter>
    </form>
  );
}

function EditWorkstreamBody({
  environmentId,
  nameRef,
  entry,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly nameRef: RefObject<HTMLInputElement | null>;
  readonly entry: WorkstreamEntry;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const actions = useWorkstreamActions(environmentId);
  const m = useMessages();
  const threads = useQuietThreadShells(false);
  const nameId = useId();
  const briefId = useId();
  const { workstream } = entry;
  const isArchived = workstream.archivedAt != null;

  const [name, setName] = useState(workstream.name);
  const [brief, setBrief] = useState(workstream.brief ?? "");
  const [resources, setResources] = useState<ReadonlyArray<string>>(workstream.resources ?? []);
  const [icon, setIcon] = useState<ProjectIconOverride | null>(workstream.icon ?? null);
  const [iconChanged, setIconChanged] = useState(false);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const trimmedName = name.trim();
  const changes = workstreamChanges(workstream, { name, brief, resources, icon, iconChanged });
  const hasChanges = Object.keys(changes).length > 0;
  const pullRequests = workstreamPullRequests(threads, environmentId, entry.id);

  const save = async () => {
    if (pending || trimmedName === "") {
      return;
    }
    if (!hasChanges) {
      onClose();
      return;
    }
    setPending(true);
    const accepted = await actions.update(entry, changes);
    setPending(false);
    if (accepted) {
      onClose();
    }
  };

  const archive = async () => {
    setPending(true);
    const accepted = await actions.archive(entry);
    setPending(false);
    if (!accepted) {
      return;
    }
    showWorkstreamUndoToast({
      undoLabel: gt`Undo`,
      title: m(msg("Workstream archived")),
      workstreamName: workstream.name,
      onUndo: () => void actions.unarchive(entry),
    });
    onClose();
  };

  const unarchive = async () => {
    setPending(true);
    const accepted = await actions.unarchive(entry);
    setPending(false);
    if (accepted) {
      onClose();
    }
  };

  const remove = async () => {
    setPending(true);
    const accepted = await actions.remove(entry.id);
    setPending(false);
    if (!accepted) {
      return;
    }
    showWorkstreamUndoToast({
      undoLabel: gt`Undo`,
      title: m(msg("Workstream deleted")),
      workstreamName: workstream.name,
      onUndo: () => void actions.restore(entry.id, workstream),
    });
    onClose();
  };

  return (
    <>
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <T>Edit workstream</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <Label htmlFor={nameId}>
                <T>Name</T>
              </Label>
              <Input
                id={nameId}
                ref={nameRef}
                maxLength={WORKSTREAM_NAME_MAX_LENGTH}
                value={name}
                readOnly={pending}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <div className="flex items-center gap-3">
              <span className="text-base/4.5 font-medium sm:text-sm/4">
                <T>Icon</T>
              </span>
              <WorkstreamIcon
                environmentId={environmentId}
                name={trimmedName === "" ? workstream.name : trimmedName}
                icon={icon}
                className="size-6"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => setIconPickerOpen(true)}
              >
                <T>Choose icon</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                disabled={pending || icon === null}
                onClick={() => {
                  setIcon(null);
                  setIconChanged(true);
                }}
              >
                <T context="verb, resets the icon to the default">Reset</T>
              </Button>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor={briefId}>
                  <T>Brief</T>
                </Label>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {gt`${{ count: brief.length }} / ${{ max: WORKSTREAM_BRIEF_MAX_LENGTH }}`}
                </span>
              </div>
              <Textarea
                id={briefId}
                rows={5}
                maxLength={WORKSTREAM_BRIEF_MAX_LENGTH}
                value={brief}
                readOnly={pending}
                onChange={(event) => setBrief(event.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                <T>
                  Added to the first message of every new thread started in this workstream. Editing
                  it does not change existing threads.
                </T>
              </p>
            </div>

            <WorkstreamResourcesField
              resources={resources}
              disabled={pending}
              onChange={setResources}
            />

            <div className="flex flex-col gap-2">
              <span className="text-base/4.5 font-medium sm:text-sm/4">
                <T>Pull requests</T>
              </span>
              <WorkstreamPullRequestList pullRequests={pullRequests} />
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <div className="flex flex-col-reverse gap-2 sm:mr-auto sm:flex-row">
            <Button type="button" variant="destructive-outline" disabled={pending} onClick={remove}>
              <T>Delete</T>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={isArchived ? unarchive : archive}
            >
              {isArchived ? <T>Unarchive</T> : <T>Archive</T>}
            </Button>
          </div>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" disabled={pending || trimmedName === "" || !hasChanges}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </form>
      {iconPickerOpen ? (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            current={icon}
            projectName={trimmedName === "" ? workstream.name : trimmedName}
            open
            onOpenChange={setIconPickerOpen}
            onSelect={(selected) => {
              setIcon(selected);
              setIconChanged(true);
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}

const RESOURCE_ICON: Record<WorkstreamResourceKind, LucideIcon> = {
  "pull-request": PullRequestGlyph.pullRequest,
  issue: CircleDotIcon,
  link: LinkIcon,
  path: FolderIcon,
};

/** A path whose last part has an extension reads as a file; anything else as a folder. */
function resourceIcon(kind: WorkstreamResourceKind, value: string): LucideIcon {
  if (kind === "path" && /\.[A-Za-z0-9]+$/.test(value)) {
    return FileIcon;
  }
  return RESOURCE_ICON[kind];
}

function WorkstreamResourcesField({
  resources,
  disabled,
  onChange,
}: {
  readonly resources: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (resources: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const full = resources.length >= WORKSTREAM_RESOURCES_MAX;

  const add = (text: string) => {
    onChange(addWorkstreamResources(resources, text, WORKSTREAM_RESOURCES_MAX));
    setDraft("");
  };

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={inputId}>
        <T>Resources</T>
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id={inputId}
          value={draft}
          maxLength={WORKSTREAM_RESOURCE_MAX_LENGTH}
          placeholder={gt`A file or folder path, or a pull request or issue link`}
          readOnly={disabled}
          disabled={full}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // Enter adds the resource; without this it would save the whole dialog.
            if (event.key === "Enter") {
              event.preventDefault();
              add(draft);
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (pasted.includes("\n")) {
              event.preventDefault();
              add(pasted);
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={disabled || full || draft.trim() === ""}
          onClick={() => add(draft)}
        >
          <T context="verb, adds a resource to the list">Add</T>
        </Button>
      </div>
      {resources.length === 0 ? null : (
        <ul className="flex flex-col">
          {resources.map((resource) => {
            const info = describeWorkstreamResource(resource);
            const Icon = resourceIcon(info.kind, resource);
            return (
              <li key={resource} className="flex min-h-8 items-center gap-2 rounded-lg px-1">
                <Icon aria-hidden className="size-4 shrink-0 text-icon-muted" />
                {info.url === null ? (
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{info.label}</span>
                ) : (
                  <a
                    href={info.url}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 flex-1 truncate text-sm hover:underline"
                  >
                    {info.label}
                  </a>
                )}
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Remove ${{ resource: info.label }}`}
                  disabled={disabled}
                  onClick={() => onChange(resources.filter((entry) => entry !== resource))}
                >
                  <XIcon aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-muted-foreground text-xs">
        <T>Listed under the brief in the first message. Paste several lines to add them at once.</T>
      </p>
    </div>
  );
}

function WorkstreamPullRequestList({
  pullRequests,
}: {
  readonly pullRequests: ReadonlyArray<ThreadPullRequestLink>;
}) {
  if (pullRequests.length === 0) {
    return (
      <p className="text-muted-foreground text-xs">
        <T>No pull requests are linked to threads in this workstream yet.</T>
      </p>
    );
  }
  return (
    <ul className="flex flex-col">
      {pullRequests.map((link) => (
        <li key={link.url}>
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className={cn(PULL_REQUEST_ROW_CLASS, "px-1 text-sm hover:bg-accent/50")}
          >
            {link.snapshot === null ? (
              <span className="size-4 shrink-0" />
            ) : (
              <PullRequestStateGlyph state={link.snapshot.state} isDraft={link.snapshot.isDraft} />
            )}
            <span className={PULL_REQUEST_ROW_NUMBER_CLASS}>#{link.number}</span>
            <span className="min-w-0 flex-1 truncate">
              {link.snapshot?.title ?? link.repository}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
