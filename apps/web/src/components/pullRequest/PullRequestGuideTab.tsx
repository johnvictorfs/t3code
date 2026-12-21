import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type {
  PullRequestReviewGuideStop,
  ReviewGuideProjections,
} from "@t3tools/contracts/pullRequestReviewGuide";
import type { EnvironmentQueryView } from "~/state/query";
import { msg, T, useGT, useMessages } from "gt-react";
import { ScrollTextIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import type { ShortcutMatchContext } from "~/keybindings";
import type { ReviewCommentContext } from "~/reviewCommentContext";

import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { GuideProjections } from "./guide/GuideProjections";
import { ProjectionProgress, ProjectionViewer } from "./guide/ProjectionViewer";
import type { ExcerptCommenting } from "./guide/GuideExcerpt";
import { GuideProseContext } from "./guide/GuideProse";
import { GuideTour } from "./guide/GuideTour";
import { useReviewGuideWriter } from "./guide/useReviewGuideWriter";
import {
  nextPendingReviewCommentId,
  pullRequestReviewKey,
  usePendingReviewComments,
  usePullRequestReviewStore,
} from "./pullRequestReviewStore";
import type { PullRequestCompletionScope } from "./PullRequestMarkdownTextarea";

export function PullRequestGuideTab({
  sinceReview,
  onCompareSinceReview,
  projectionQuery,
  headSha,
  baseBranch,
  guidesEnabled,
  environmentId,
  reference,
  title,
  workspaceRoot,
  active,
  getShortcutContext,
  canComment,
  rangeComments,
  completionScope,
  onAskAboutLines,
  onAskAboutStop,
  onFinishReview,
  onOpenFile,
  onTourShown,
}: {
  sinceReview?: string | undefined;
  onCompareSinceReview?: (() => void) | undefined;
  projectionQuery: Pick<
    EnvironmentQueryView<ReviewGuideProjections>,
    "data" | "error" | "isPending" | "refresh"
  >;
  headSha: string | null;
  baseBranch: string;
  guidesEnabled: boolean;
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  title: string | null;
  workspaceRoot: string;
  active: boolean;
  getShortcutContext: () => ShortcutMatchContext;
  canComment: boolean;
  rangeComments: boolean;
  completionScope: PullRequestCompletionScope | null;
  onAskAboutLines: ((comment: ReviewCommentContext, request: string) => void) | null;
  onAskAboutStop:
    | ((stop: PullRequestReviewGuideStop, index: number, question: string) => void)
    | null;
  onFinishReview: (() => void) | null;
  onOpenFile: (path: string) => void;
  onTourShown?: (() => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { query, data, running, canWrite, write } = useReviewGuideWriter({
    environmentId,
    reference,
    title,
  });
  const reviewKey = pullRequestReviewKey(reference);
  const pending = usePendingReviewComments(reference);
  const addComment = usePullRequestReviewStore((store) => store.addComment);
  const removeComment = usePullRequestReviewStore((store) => store.removeComment);
  const commenting: ExcerptCommenting | null =
    !canComment && onAskAboutLines === null
      ? null
      : {
          canComment,
          rangeComments,
          completionScope,
          pending,
          onComment: ({ path, oldPath, position, startPosition, body }) =>
            addComment(reviewKey, {
              id: nextPendingReviewCommentId(),
              path,
              ...(oldPath === null ? {} : { oldPath }),
              ...(startPosition === undefined ? {} : { startPosition }),
              position,
              body,
            }),
          onRemove: (commentId) => removeComment(reviewKey, commentId),
          onAskAgent: onAskAboutLines,
        };
  const guide = guidesEnabled ? (data?.guide ?? null) : null;
  const [selectedView, setSelectedView] = useState("tour");
  const currentGuide = !sinceReview && guide?.headSha === headSha ? guide : null;
  const projections = projectionQuery.data ?? currentGuide?.projections;
  const viewers = projectionQuery.data?.viewers ?? [];
  const canView = headSha !== null && viewers.length > 0;
  let view = selectedView;
  if ((view === "tour" && !guide) || (view === "viewer" && !canView)) {
    view = "projections";
  }
  const tourShown = active && view === "tour";
  const reportTourShown = useEffectEvent(() => onTourShown?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the parent once the loaded guide tour is on screen, which data arrival can cause
  useEffect(() => {
    if (tourShown) reportTourShown();
  }, [tourShown]);
  const runState = data?.run ?? null;
  const currentHeadSha = headSha ?? data?.currentHeadSha ?? null;
  const stale = guide !== null && currentHeadSha !== null && currentHeadSha !== guide.headSha;
  const failure =
    runState?._tag === "Failed" && runState.headSha === currentHeadSha ? runState.detail : null;
  const writeButton = (label: string, size: "sm" | "xs") =>
    guidesEnabled && canWrite ? (
      <Button size={size} variant="outline" disabled={running} onClick={() => void write()}>
        {running ? <Spinner /> : <ScrollTextIcon aria-hidden className="size-3.5" />}
        {running ? gt`Reading the change...` : label}
      </Button>
    ) : null;

  const banner =
    stale || failure !== null || running ? (
      <Alert variant={running ? "info" : "warning"}>
        {running ? <Spinner /> : <TriangleAlertIcon />}
        <AlertDescription>
          {running ? (
            gt`Rewriting this guide. You will be told when the new one is ready.`
          ) : failure === null ? (
            gt`Written before the latest push.`
          ) : (
            <>
              {gt`Could not rewrite this guide. Check the review guide model in Settings → Source control.`}
              <FailureDetails detail={failure} />
            </>
          )}
        </AlertDescription>
        {!running && canWrite ? <AlertAction>{writeButton(gt`Rewrite`, "xs")}</AlertAction> : null}
      </Alert>
    ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-border/60 px-4 py-2">
        <ToggleGroup
          aria-label={gt`Guide`}
          value={[view]}
          onValueChange={([value]) => {
            if (value) {
              setSelectedView(value);
            }
          }}
        >
          {guide ? <Toggle value="tour">{gt`Review tour`}</Toggle> : null}
          <Toggle value="projections">{gt`Projections`}</Toggle>
          {canView ? <Toggle value="viewer">{gt`Interactive`}</Toggle> : null}
        </ToggleGroup>
        {onCompareSinceReview && view !== "tour" ? (
          <Button
            size="xs"
            variant="outline"
            aria-pressed={Boolean(sinceReview)}
            onClick={onCompareSinceReview}
          >{gt`Since my last review`}</Button>
        ) : null}
        {!guide ? writeButton(failure === null ? gt`Write guide` : gt`Try again`, "sm") : null}
      </div>
      {view === "viewer" && headSha && active ? (
        <ProjectionViewer
          key={`${headSha}:${baseBranch}:${sinceReview}`}
          environmentId={environmentId}
          input={{ ...reference, headSha, baseBranch, ...(sinceReview ? { sinceReview } : {}) }}
          viewers={viewers}
        />
      ) : null}
      {view === "projections" ? (
        <div
          tabIndex={-1}
          data-workspace-focus-default
          className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both outline-none"
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-5 p-4">
            {guide ? banner : null}
            {guidesEnabled && !guide ? (
              <>
                {query.error ? <Alert>{query.error}</Alert> : null}
                {failure && !running ? (
                  <Alert variant="warning">
                    <AlertDescription>
                      {resolve(FAILURE_HINT)}
                      <FailureDetails detail={failure} />
                    </AlertDescription>
                  </Alert>
                ) : null}
              </>
            ) : null}
            {projectionQuery.isPending ? (
              <ProjectionProgress key={headSha} progress={projectionQuery.data?.progress} />
            ) : null}
            {projections?.status === "timeout" ? (
              <Alert variant="warning">
                <AlertDescription>
                  <T>The comparison timed out. Some diagrams may be missing.</T>
                </AlertDescription>
              </Alert>
            ) : null}
            {projectionQuery.error || !headSha ? (
              <Alert variant="warning">
                <AlertDescription>
                  {projectionQuery.error ?? gt`The pull request has no head commit to compare.`}
                </AlertDescription>
              </Alert>
            ) : null}
            {projectionQuery.error ||
            (projections &&
              projections.status !== "complete" &&
              projections.status !== "loading") ? (
              <Button
                className="self-start"
                size="xs"
                variant="outline"
                disabled={projectionQuery.isPending}
                onClick={projectionQuery.refresh}
              >{gt`Retry`}</Button>
            ) : null}
            {projections || currentGuide ? (
              <GuideProjections
                key={`${headSha}:${baseBranch}:${sinceReview}`}
                environmentId={environmentId}
                input={
                  headSha
                    ? { ...reference, headSha, baseBranch, ...(sinceReview ? { sinceReview } : {}) }
                    : null
                }
                projections={projections}
                stops={currentGuide?.stops ?? []}
                onOpenFile={onOpenFile}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      {guide ? (
        <div hidden={view !== "tour"} className="min-h-0 flex-1">
          <GuideProseContext value={{ environmentId, cwd: workspaceRoot }}>
            <GuideTour
              environmentId={environmentId}
              reference={reference}
              guide={currentGuide && projections ? { ...guide, projections } : guide}
              banner={banner}
              active={tourShown}
              getShortcutContext={getShortcutContext}
              commenting={commenting}
              onAsk={
                onAskAboutStop === null
                  ? null
                  : (index, question) => {
                      const stop = guide.stops[index];
                      if (stop !== undefined) onAskAboutStop(stop, index, question);
                    }
              }
              onFinish={onFinishReview}
              onOpenFile={onOpenFile}
            />
          </GuideProseContext>
        </div>
      ) : null}
    </div>
  );
}

const FAILURE_HINT = msg("Check the review guide model in Settings → Source control & issues.");

function FailureDetails({ detail }: { detail: string }) {
  return (
    <details className="w-full max-w-lg text-xs text-muted-foreground">
      <summary className="cursor-pointer rounded-sm -outline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <T>Technical details</T>
      </summary>
      <pre className="scrollbar-gutter-both mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/40 p-3 text-left font-mono text-xs">
        {detail}
      </pre>
    </details>
  );
}
