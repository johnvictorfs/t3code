import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestProjectionsInput } from "@t3tools/contracts/pullRequest";
import type { ReviewGuideProjections } from "@t3tools/contracts/pullRequestReviewGuide";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useNowSecond } from "~/hooks/useNowSecond";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../../ui/select";
import { Spinner } from "../../ui/spinner";

export function ProjectionProgress({ progress }: { progress: ReviewGuideProjections["progress"] }) {
  const gt = useGT();
  const resolve = useMessages();
  const now = useNowSecond();
  const [start] = useState(now);
  let label = gt`Waiting for the server`;
  if (progress?.stage === "checkout") {
    label = gt`Preparing the comparison`;
  } else if (progress?.stage === "discover") {
    label = gt`Finding matching diagrams`;
  } else if (progress?.stage === "render" || progress?.stage === "interactive") {
    label = gt`Rendering ${{ title: progress.title }}`;
  }
  return (
    <div className="flex min-h-8 items-center gap-2 text-xs text-muted-foreground">
      <Spinner size="sm" aria-hidden />
      <span role="status" className="min-w-0 truncate">
        {label}
        {progress?.stage === "render" ? ` (${progress.index} / ${progress.total})` : null}
      </span>
      <span className="ml-auto shrink-0 tabular-nums">
        {now > start ? formatDuration(now - start, resolve) : null}
      </span>
    </div>
  );
}

function themedProjectionPage(html: string, theme: HtmlRenderTheme) {
  const variables = {
    ...theme.variables,
    "--surface-canvas": theme.variables["--background"],
    "--surface-raised": theme.variables["--card"],
    "--surface-header": theme.variables["--card"],
    "--surface-inset": theme.variables["--muted"],
    "--divider": theme.variables["--border"],
    "--control-border": theme.variables["--border"],
    "--font-family": theme.variables["--font-sans"],
    "--font-family-mono": theme.variables["--font-mono"],
  };
  const tokens = Object.entries(variables)
    .flatMap(([name, value]) =>
      value ? [`--pj-${name.slice(2)}:${value.replace(/[;{}<>]/g, "")} !important;`] : [],
    )
    .join("");
  const style = `<style>.pj-root{${tokens}color-scheme:${theme.appearance}}</style>`;
  // The offline viewer chooses its nested renderer's palette via matchMedia, not --theme.
  const nonce = html.match(/<script type="module" nonce="([a-f0-9]+)"/)?.[1];
  const mode = theme.appearance === "dark" ? "all" : "not all";
  const media = nonce
    ? `<script nonce="${nonce}">const media = window.matchMedia.bind(window);
       window.matchMedia = query => media(query === "(prefers-color-scheme: dark)" ? "${mode}" : query);</script>`
    : "";
  return html.replace("</head>", () => `${style}${media}</head>`);
}

export function ProjectionViewer({
  environmentId,
  input,
  viewers,
}: {
  environmentId: EnvironmentId;
  input: PullRequestProjectionsInput;
  viewers: NonNullable<ReviewGuideProjections["viewers"]>;
}) {
  const gt = useGT();
  const theme = useHtmlRenderTheme();
  const [id, setId] = useState<string | null>(null);
  const selected = viewers.find((item) => item.id === id) ?? viewers[0];
  const query = useEnvironmentQuery(
    selected
      ? pullRequestEnvironment.projections({
          environmentId,
          input: { ...input, viewerId: selected.id },
        })
      : null,
  );
  const html = query.data?.html;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {selected && viewers.length > 1 ? (
        <div className="flex border-b border-border/60 px-4 py-2">
          <Select value={selected.id} onValueChange={setId}>
            <SelectTrigger size="xs" className="max-w-full" aria-label={gt`Projections`}>
              <span className="truncate">{selected.title}</span>
            </SelectTrigger>
            <SelectPopup>
              {viewers.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      {query.error ? (
        <Alert variant="warning">
          <AlertDescription>{query.error}</AlertDescription>
          <Button size="xs" variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
        </Alert>
      ) : null}
      {query.isPending && !html ? (
        <div className="p-4">
          <ProjectionProgress progress={query.data?.progress} />
        </div>
      ) : null}
      {html && selected ? (
        <iframe
          title={selected.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="min-h-0 w-full flex-1 border-0"
          srcDoc={themedProjectionPage(html, theme)}
        />
      ) : null}
    </div>
  );
}
