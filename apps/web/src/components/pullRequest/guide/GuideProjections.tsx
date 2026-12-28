import { stopFilePaths } from "@t3tools/client-runtime/review-guide-tour";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestProjectionsInput } from "@t3tools/contracts/pullRequest";
import type {
  PullRequestReviewGuideStop,
  ReviewGuideProjections,
} from "@t3tools/contracts/pullRequestReviewGuide";
import { T, useGT } from "gt-react";
import { ArrowRightIcon, ArrowUpRightIcon, FocusIcon, Maximize2Icon } from "lucide-react";
import { useState } from "react";

import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { ExpandedImageDialog } from "../../chat/ExpandedImageDialog";
import { MermaidFilePreview } from "../../files/MermaidFilePreview";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { ProjectionProgress } from "./ProjectionViewer";

type Flow = NonNullable<PullRequestReviewGuideStop["flow"]>;

export function GuideFlow({ flow }: { flow: Flow }) {
  // Only labels come from the model. IDs, arrows and diagram syntax belong to the viewer.
  const nodes = new Map<string, string>();
  const text = (label: string) => label.replace(/[^\p{L}\p{N} ._()+/:-]/gu, " ").trim();
  const node = (label: string) => {
    const id = nodes.get(label) ?? `n${nodes.size}`;
    nodes.set(label, id);
    return `${id}["${text(label)}"]`;
  };
  const lines = flow.map(
    ({ from, action, to }) => `${node(from)} -->|"${text(action)}"| ${node(to)}`,
  );
  return (
    <div className="min-w-0 rounded-lg border border-border">
      <MermaidFilePreview text={["flowchart TD", ...lines].join("\n")} />
    </div>
  );
}

function ProjectionPath({
  path,
  onOpenFile,
}: {
  path: string;
  onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      onClick={() => onOpenFile(path)}
      aria-label={gt`Open ${{ path }} in Code`}
      className="inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-xs break-all text-muted-foreground hover:text-foreground hover:underline"
    >
      <span className="text-left">{path}</span>
      <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
    </button>
  );
}

export function GuideProjections({
  environmentId,
  input,
  projections,
  stops,
  onOpenFile,
}: {
  environmentId: EnvironmentId;
  input: PullRequestProjectionsInput | null;
  projections: ReviewGuideProjections | undefined;
  stops: readonly PullRequestReviewGuideStop[];
  onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  const [focus, setFocus] = useState<PullRequestProjectionsInput["focus"]>();
  const query = useEnvironmentQuery(
    focus && input
      ? pullRequestEnvironment.projections({
          environmentId,
          input: { ...input, focus },
        })
      : null,
  );
  const focused = query.data?.images[0];
  const totals = { breaking: 0, unknown: 0, additive: 0, compatible: 0 };
  for (const { compatibility } of projections?.images ?? []) {
    if (compatibility) {
      totals.breaking += compatibility.breaking;
      totals.unknown += compatibility.unknown;
      totals.additive += compatibility.additive;
      totals.compatible += compatibility.compatible;
    }
  }
  const exportsByPath = new Map(projections?.exports?.map((item) => [item.path, item]));
  const groups = stops.map((stop) => ({ stop, paths: stopFilePaths(stop) }));
  const covered = new Set(groups.flatMap(({ paths }) => paths));
  const remaining = (projections?.files ?? [...exportsByPath.keys()]).filter(
    (path) => !covered.has(path),
  );
  return (
    <>
      {focus ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setFocus(undefined);
            }
          }}
        >
          <DialogPopup className="w-[90vw] max-w-6xl">
            <DialogTitle>{gt`Focused diagram`}</DialogTitle>
            <div className="flex h-[65vh] items-center justify-center overflow-auto scrollbar-gutter-both">
              {query.error ? (
                <div role="alert">
                  {query.error} <Button size="xs" onClick={query.refresh}>{gt`Retry`}</Button>
                </div>
              ) : null}
              {query.isPending && !focused ? (
                <ProjectionProgress progress={query.data?.progress} />
              ) : null}
              {focused ? (
                <img
                  src={`data:image/png;base64,${focused.png}`}
                  width={focused.width}
                  height={focused.height}
                  className="max-h-full max-w-full object-contain"
                  alt={focused.title}
                />
              ) : null}
            </div>
          </DialogPopup>
        </Dialog>
      ) : null}
      {Object.values(totals).some(Boolean) ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg border border-border px-3 py-2 text-sm">
          <strong>{gt`API compatibility`}</strong>
          <span className={totals.breaking ? "text-diff-deletion" : undefined}>
            {gt`Breaking`}: {totals.breaking}
          </span>
          <span>
            {gt`Needs review`}: {totals.unknown}
          </span>
          <span>
            {gt`Additive`}: {totals.additive}
          </span>
          <span>
            {gt`Compatible`}: {totals.compatible}
          </span>
        </div>
      ) : null}
      {projections?.impact?.map(({ workspace, direct, indirect }) => (
        <details key={workspace} className="rounded-lg border border-border px-3 py-2 text-sm">
          <summary className="cursor-pointer">
            {gt`Potential impact`} · <code>{workspace}</code> ({direct.length + indirect.length})
          </summary>
          <p className="mt-2 break-words">
            {gt`Direct consumers`}: <code>{direct.join(", ")}</code>
          </p>
          {indirect.length ? (
            <p className="break-words">
              {gt`Indirect consumers`}: <code>{indirect.join(", ")}</code>
            </p>
          ) : null}
        </details>
      ))}
      {projections?.typescriptApiUnavailable ? (
        <p className="text-xs text-muted-foreground">
          <T>
            TypeScript: comparing declared exports and signatures without resolving imported or
            inferred types.
          </T>
        </p>
      ) : null}
      {[...groups, { stop: null, paths: remaining }].map(({ stop, paths }, index) => {
        if (!paths.length) {
          return null;
        }
        const evidence = new Set(stop?.flow?.map((edge) => edge.path));
        return (
          <section key={`${stop?.title}:${paths[0]}`} className="flex min-w-0 flex-col gap-2">
            {stop ? (
              <h3 className="text-sm font-semibold">
                {index + 1}. {stop.title}
              </h3>
            ) : null}
            {stop?.flow?.length ? (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <T>Agent</T>
                  {[...evidence].map((path) => (
                    <ProjectionPath key={path} path={path} onOpenFile={onOpenFile} />
                  ))}
                </div>
                <GuideFlow flow={stop.flow} />
              </>
            ) : null}
            <details
              className="rounded-lg border border-border px-3 py-2 text-sm"
              open={paths.length <= 5 || paths.some((path) => exportsByPath.has(path))}
            >
              <summary className="cursor-pointer">
                <T>Files</T> ({paths.length})
              </summary>
              <ul className="mt-2 flex flex-col gap-1">
                {paths.map((path) => {
                  const change = exportsByPath.get(path);
                  const diagram =
                    change &&
                    projections?.typescriptApiUnavailable &&
                    /\.[cm]?tsx?$/i.test(path) &&
                    change.removed.length > 0 &&
                    change.added.length > 0;
                  return (
                    <li key={path} className="flex flex-wrap items-baseline gap-x-2">
                      <ProjectionPath path={path} onOpenFile={onOpenFile} />
                      {diagram ? (
                        <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-2 font-mono text-xs">
                          <div className="min-w-0 rounded border border-border p-2 text-diff-deletion">
                            {change.removed.map((label) => (
                              <div key={label} className="whitespace-pre-wrap break-all">
                                − {label}
                              </div>
                            ))}
                          </div>
                          <ArrowRightIcon className="size-4 text-muted-foreground" aria-hidden />
                          <div className="min-w-0 rounded border border-border p-2 text-diff-addition-foreground">
                            {change.added.map((label) => (
                              <div key={label} className="whitespace-pre-wrap break-all">
                                + {label}
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {change && !diagram ? (
                        <code className="flex flex-wrap gap-x-2 text-xs break-all">
                          <span className="text-muted-foreground">export</span>
                          {change.removed.map((name) => (
                            <span key={name} className="text-diff-deletion">
                              − {name}
                            </span>
                          ))}
                          {change.added.map((name) => (
                            <span key={name} className="text-diff-addition-foreground">
                              + {name}
                            </span>
                          ))}
                        </code>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </details>
          </section>
        );
      })}
      {projections?.status === "unavailable" ? (
        <p className="text-sm text-muted-foreground">
          <T>Install the Projections CLI on the T3 Code server, then retry.</T>
        </p>
      ) : null}
      {projections?.status === "failed" ? (
        <p className="text-sm text-muted-foreground">
          <T>Some diagrams could not be generated. Check the server logs and retry.</T>
        </p>
      ) : null}
      {projections?.status === "complete" &&
      !projections.impact?.length &&
      projections.images.length === 0 &&
      exportsByPath.size === 0 &&
      !stops.some((stop) => stopFilePaths(stop).length) ? (
        <p className="text-sm text-muted-foreground">
          <T>No supported projections changed in this pull request.</T>
        </p>
      ) : null}
      {projections?.images.map((image) => (
        <ProjectionImage
          key={image.title + image.paths[0]}
          image={image}
          onOpenFile={onOpenFile}
          onFocus={input ? setFocus : undefined}
        />
      ))}
    </>
  );
}

const collapsedChangeCount = 12;
const markers = {
  added: { symbol: "+", color: "text-diff-addition-foreground" },
  modified: { symbol: "~", color: "text-warning-foreground" },
  removed: { symbol: "−", color: "text-diff-deletion" },
};

export function ProjectionImage({
  image,
  onFocus,
  onOpenFile,
}: {
  image: ReviewGuideProjections["images"][number];
  onFocus?: ((focus: NonNullable<PullRequestProjectionsInput["focus"]>) => void) | undefined;
  onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const changes = image.changes ?? [];
  const counts = { added: 0, modified: 0, removed: 0 };
  for (const { status } of changes) {
    counts[status]++;
  }
  const breaking = image.compatibility?.breaking ?? 0;
  const { projection } = image;
  const levels = {
    breaking: gt`Breaking`,
    unknown: gt`Needs review`,
    additive: gt`Additive`,
    compatible: gt`Compatible`,
  };
  const src = `data:image/png;base64,${image.png}`;
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-border">
      <figcaption className="flex flex-wrap items-center gap-x-2 bg-muted/40 px-3 py-2 text-sm font-medium">
        {image.title}
        {image.paths.map((path) => (
          <ProjectionPath key={path} path={path} onOpenFile={onOpenFile} />
        ))}
        {changes.length > 0 ? (
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2 text-xs tabular-nums">
            {(["added", "modified", "removed"] as const).map((status) =>
              counts[status] > 0 ? (
                <span key={status} className={markers[status].color}>
                  {markers[status].symbol}
                  {counts[status]}
                </span>
              ) : null,
            )}
            {breaking > 0 ? (
              <span className="text-diff-deletion">
                {levels.breaking}: {breaking}
              </span>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              aria-haspopup="dialog"
              onClick={() => setExpanded(true)}
            >
              <Maximize2Icon aria-hidden />
              <T>Diagram</T>
            </Button>
          </div>
        ) : null}
      </figcaption>
      {changes.length > 0 ? (
        <div className="border-t border-border px-3 py-2">
          <ul className="max-h-96 overflow-auto font-mono text-sm select-text">
            {changes
              .slice(0, showMore ? changes.length : collapsedChangeCount)
              .map(({ id, status, label, previous, compatibility, entity }) => (
                <li key={id} className="flex gap-2 break-all">
                  <span className={markers[status].color}>{markers[status].symbol}</span>
                  <div className="min-w-0 flex-1">
                    {previous ? (
                      <div className="flex gap-2 text-diff-deletion">
                        − <span>{previous}</span>
                      </div>
                    ) : null}
                    <div
                      className={previous ? "flex gap-2 text-diff-addition-foreground" : undefined}
                    >
                      {previous ? "+ " : null}
                      {entity && projection && onFocus ? (
                        <button
                          type="button"
                          className="cursor-zoom-in text-left hover:underline"
                          aria-label={`${gt`Focused diagram`}: ${label}`}
                          onClick={() => onFocus({ projection, entity: id })}
                        >
                          {label} <FocusIcon aria-hidden className="inline size-3" />
                        </button>
                      ) : (
                        <span>{label}</span>
                      )}
                    </div>
                    {compatibility ? (
                      <p className="font-sans text-xs break-normal text-muted-foreground">
                        <strong
                          className={
                            compatibility.level === "breaking" ? "text-diff-deletion" : undefined
                          }
                        >
                          {levels[compatibility.level]}
                        </strong>{" "}
                        · {compatibility.reason}
                      </p>
                    ) : null}
                  </div>
                </li>
              ))}
          </ul>
          {changes.length > collapsedChangeCount ? (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={showMore}
              onClick={() => setShowMore(!showMore)}
            >
              {showMore ? gt`Show less` : gt`Show more`}
            </Button>
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          aria-haspopup="dialog"
          className="relative block w-full cursor-zoom-in focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={() => setExpanded(true)}
        >
          <img
            loading="lazy"
            src={src}
            width={image.width}
            height={image.height}
            className="mx-auto h-auto max-h-[60vh] max-w-full object-contain"
            alt={image.title}
          />
          <Maximize2Icon
            aria-hidden
            className="absolute top-2 right-2 size-6 rounded-md bg-background/90 p-1 shadow-sm"
          />
        </button>
      )}
      {expanded ? (
        <ExpandedImageDialog
          preview={{ images: [{ src, name: image.title, mimeType: "image/png" }], index: 0 }}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </figure>
  );
}
