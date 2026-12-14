import { stopFilePaths } from "@t3tools/client-runtime/review-guide-tour";
import type { PullRequestReviewGuideStop, ReviewGuideProjections } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, Maximize2Icon } from "lucide-react";
import { useState } from "react";

import { ExpandedImageDialog } from "../../chat/ExpandedImageDialog";
import { MermaidFilePreview } from "../../files/MermaidFilePreview";
import { Button } from "../../ui/button";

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
  projections,
  stops,
  onOpenFile,
}: {
  projections: ReviewGuideProjections | undefined;
  stops: readonly PullRequestReviewGuideStop[];
  onOpenFile: (path: string) => void;
}) {
  const exportsByPath = new Map(projections?.exports?.map((item) => [item.path, item]));
  const groups = stops.map((stop) => ({ stop, paths: stopFilePaths(stop) }));
  const covered = new Set(groups.flatMap(({ paths }) => paths));
  const remaining = (projections?.files ?? [...exportsByPath.keys()]).filter(
    (path) => !covered.has(path),
  );
  return (
    <>
      {projections?.typescriptApiUnavailable ? (
        <p className="text-xs text-muted-foreground">
          <T>
            The TypeScript API diagram is unavailable. The guide compares export names without
            resolving types.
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
                  return (
                    <li key={path} className="flex flex-wrap items-baseline gap-x-2">
                      <ProjectionPath path={path} onOpenFile={onOpenFile} />
                      {change ? (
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
      projections.images.length === 0 &&
      exportsByPath.size === 0 &&
      !stops.some((stop) => stopFilePaths(stop).length) ? (
        <p className="text-sm text-muted-foreground">
          <T>No supported projections changed in this pull request.</T>
        </p>
      ) : null}
      {projections?.images.map((image) => (
        <ProjectionImage key={image.title + image.paths[0]} image={image} onOpenFile={onOpenFile} />
      ))}
    </>
  );
}

const markers = {
  added: <span className="text-diff-addition-foreground">+</span>,
  removed: <span className="text-diff-deletion">−</span>,
  modified: <span className="text-warning-foreground">~</span>,
};

export function ProjectionImage({
  image,
  onOpenFile,
}: {
  image: ReviewGuideProjections["images"][number];
  onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const changes = image.changes ?? [];
  const src = `data:image/png;base64,${image.png}`;
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-border">
      <figcaption className="flex flex-wrap items-center gap-x-2 bg-muted/40 px-3 py-2 text-sm font-medium">
        {image.title}
        {image.paths.map((path) => (
          <ProjectionPath key={path} path={path} onOpenFile={onOpenFile} />
        ))}
      </figcaption>
      {changes.length > 0 ? (
        <div className="border-t border-border px-3 py-2">
          <ul className="max-h-64 overflow-auto font-mono text-sm select-text">
            {changes.slice(0, showMore ? changes.length : 5).map(({ id, status, label }) => (
              <li key={id} className="flex gap-2 break-all">
                {markers[status]}
                <span>{label}</span>
              </li>
            ))}
          </ul>
          {changes.length > 5 ? (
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
      ) : null}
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
      {expanded ? (
        <ExpandedImageDialog
          preview={{ images: [{ src, name: image.title, mimeType: "image/png" }], index: 0 }}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </figure>
  );
}
