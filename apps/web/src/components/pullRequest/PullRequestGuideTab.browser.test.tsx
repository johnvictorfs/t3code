import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type { PullRequestReviewGuide } from "@t3tools/contracts/pullRequestReviewGuide";
import type { FileDiffMetadata } from "@pierre/diffs";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

const guideDiffFiles = vi.hoisted(() => new Map<string, FileDiffMetadata>());
vi.mock(import("./guide/useReviewGuideWriter"), () => ({ useReviewGuideWriter: vi.fn() }));
vi.mock(import("./guide/useGuideDiffFiles"), () => ({
  useGuideDiffFiles: () => ({
    files: guideDiffFiles,
    loading: false,
    error: null,
    retry: () => {},
  }),
}));
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";

import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../../state/server";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { useChatShortcuts } from "../chat/useChatShortcuts";
import { useReviewGuideWriter } from "./guide/useReviewGuideWriter";
import { PullRequestGuideTab } from "./PullRequestGuideTab";

const reference: PullRequestRef = {
  projectId: ProjectId.make("project"),
  repository: "owner/repo",
  number: 1,
};

const diagram = document.createElement("canvas");
diagram.width = 3200;
diagram.height = 640;
const threeStopGuide: PullRequestReviewGuide = {
  headSha: "head",
  generatedAt: "2026-11-07T00:00:00.000Z",
  modelSelection: { instanceId: "codex", model: "gpt-6.1-sol" } as never,
  projections: {
    status: "complete",
    exports: [{ path: "index.ts", added: ["calculateTotal"], removed: [] }],
    images: [
      {
        title: "Prisma schema",
        paths: ["schema.prisma"],
        png: diagram.toDataURL().split(",")[1]!,
        width: diagram.width,
        height: diagram.height,
      },
    ],
  },
  stops: ["First", "Second", "Third"].map((title) => ({
    title,
    summary: `Prose for the ${title.toLowerCase()} stop.`,
    attention: null,
    excerpts: [],
    files: title === "First" ? [{ path: "schema.prisma" }, { path: "index.ts" }] : [],
    flow:
      title === "First"
        ? [{ from: "Cart", action: "computes", to: "Total", path: "index.ts" }]
        : [],
    notes: [],
    questions: [],
  })),
};

const getShortcutContext = () => ({
  terminalFocus: false,
  terminalOpen: false,
  previewFocus: false,
  previewOpen: false,
  isWeb: true,
  isDesktop: false,
  modelPickerOpen: false,
});

function ChatBeside({
  composerKeys,
  maximizedAway,
}: {
  composerKeys: string[];
  maximizedAway: boolean;
}) {
  useChatShortcuts({
    enabled: true,
    keybindings: [],
    scriptKeybindings: [],
    getShortcutContext,
    threadFindActive: false,
    composerRef: {
      current: {
        insertTextAtEnd: (key: string) => {
          composerKeys.push(key);
          return true;
        },
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {},
    fallback: () => undefined,
  });
  return <div data-chat-column-maximized-away={maximizedAway ? "true" : "false"} />;
}

it("steps with J and K beside a chat, also after a stop button or while the chat is maximized away", async () => {
  const writer = {
    query: { isPending: false, error: null } as never,
    data: { guide: threeStopGuide, run: null, currentHeadSha: "head" },
    running: false,
    canWrite: false,
    write: async () => {},
  } satisfies ReturnType<typeof useReviewGuideWriter>;
  const composerKeys: string[] = [];
  const open = vi.fn();
  const compare = vi.fn();

  const tree = (maximizedAway: boolean, loading = false) => (
    <>
      <ChatBeside composerKeys={composerKeys} maximizedAway={maximizedAway} />
      <PullRequestGuideTab
        onCompareSinceReview={compare}
        guidesEnabled
        headSha="head"
        baseBranch="main"
        projectionQuery={{
          data: loading
            ? {
                status: "loading",
                images: [],
                files: ["index.ts"],
                progress: { stage: "render", title: "Database", index: 1, total: 2 },
              }
            : {
                ...threeStopGuide.projections!,
                impact: [{ workspace: "core", direct: ["api"], indirect: ["portal"] }],
                images: [
                  ...threeStopGuide.projections!.images,
                  {
                    ...threeStopGuide.projections!.images[0]!,
                    projection: "api",
                    title: "API",
                    paths: ["api.ts"],
                    compatibility: { breaking: 1, unknown: 0, compatible: 0, additive: 0 },
                    changes: [
                      {
                        id: "read",
                        entity: true,
                        previous: "read(id: number): User",
                        label: "read(id: string): User",
                        status: "modified",
                        compatibility: { level: "breaking", reason: "Parameter type changed." },
                      },
                    ],
                  },
                ],
                files: ["index.ts", "schema.prisma", "api.ts"],
                typescriptApiUnavailable: true,
                exports: [
                  ...threeStopGuide.projections!.exports!,
                  { path: "api.ts", removed: ["read(id: number)"], added: ["read(id: string)"] },
                ],
                viewers: [{ id: "schema", title: "Prisma schema" }],
              },
          error: null,
          isPending: loading,
          refresh: () => {},
        }}
        environmentId={EnvironmentId.make("environment")}
        reference={reference}
        title="Test pull request"
        workspaceRoot="/workspace"
        active
        getShortcutContext={getShortcutContext}
        canComment={false}
        rangeComments={false}
        completionScope={null}
        onAskAboutLines={null}
        onAskAboutStop={null}
        onFinishReview={null}
        onOpenFile={open}
      />
    </>
  );
  const write = vi.fn(async () => {});
  vi.mocked(useReviewGuideWriter).mockReturnValue({
    ...writer,
    data: { guide: null, run: null, currentHeadSha: "head" },
    canWrite: true,
    write,
  });
  await using screen = await render(tree(true, true));
  await expect.element(screen.getByRole("status")).toHaveTextContent("Rendering Database (1 / 2)");
  await expect.element(screen.getByRole("button", { name: "Open index.ts in Code" })).toBeVisible();
  await screen.rerender(tree(true));
  await expect.element(screen.getByText("Interactive")).toBeVisible();
  expect(screen.getByText("Breaking: 1").elements()).toHaveLength(2);
  await expect.element(screen.getByText(/Parameter type changed/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Focused diagram: read(id: string): User" }))
    .toBeVisible();
  await userEvent.click(screen.getByText(/Potential impact/));
  await expect.element(screen.getByText("portal", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByText("Since my last review"));
  expect(compare).toHaveBeenCalledOnce();
  await expect.element(screen.getByText("+ calculateTotal")).toBeVisible();
  await expect.element(screen.getByText("− read(id: number)", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("+ read(id: string)", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Prisma schema" })).toBeVisible();
  expect(write).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("Write guide"));
  expect(write).toHaveBeenCalledOnce();
  vi.mocked(useReviewGuideWriter).mockReturnValue(writer);
  await screen.rerender(tree(true));

  await expect.element(screen.getByRole("img", { name: "Prisma schema" })).toBeVisible();
  const diagramText = () =>
    screen.getByRole("button", { name: "Expand diagram" }).element().querySelector("svg")
      ?.textContent;
  await expect.poll(diagramText).toContain("Total");
  await userEvent.keyboard("j");
  await expect.element(screen.getByText("Prose for the second stop.")).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Prisma schema" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByText("Projections"));
  await expect.poll(diagramText).toContain("computes");
  await expect.element(screen.getByText("+ calculateTotal")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Open index.ts in Code" }).first());
  expect(open).toHaveBeenCalledWith("index.ts");
  await expect.element(screen.getByRole("img", { name: "Prisma schema" })).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "API" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("− read(id: number): User")).toBeVisible();
  await expect.element(screen.getByText("read(id: string): User")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Diagram", exact: true }));
  const viewport = page.getByRole("region", { name: "API, zoomable image" });
  await expect.element(viewport).toBeVisible();
  await userEvent.click(viewport);
  await expect.poll(() => viewport.element().scrollLeft).toBeGreaterThan(0);
  const region = viewport.element();
  region.scrollLeft = region.scrollWidth;
  expect(region.scrollLeft + region.clientWidth).toBeGreaterThanOrEqual(region.scrollWidth - 1);
  await userEvent.keyboard("{Escape}");
  await expect.element(viewport).not.toBeInTheDocument();
  await userEvent.keyboard("j");
  await userEvent.click(screen.getByText("Review tour"));
  await expect.element(screen.getByText("Prose for the second stop.")).toBeVisible();
  await screen.rerender(tree(false));
  await userEvent.click(screen.getByText("Prose for the second stop."));
  await userEvent.keyboard("k");
  await expect.element(screen.getByText("Prose for the first stop.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Next stop" }));
  await userEvent.keyboard("j");
  await expect.element(screen.getByText("Prose for the third stop.")).toBeVisible();
  await userEvent.keyboard("k");
  await expect.element(screen.getByText("Prose for the second stop.")).toBeVisible();
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent("keydown", { key: "J", bubbles: true, cancelable: true, composed: true }),
  );
  await expect.element(screen.getByText("Prose for the third stop.")).toBeVisible();
  // The K key on a Russian layout.
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "л",
      code: "KeyK",
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
  await expect.element(screen.getByText("Prose for the second stop.")).toBeVisible();
  await userEvent.keyboard("a");
  expect(composerKeys).toEqual(["a"]);
});

it("leaves a non-Latin key to a shortcut configured on it", async () => {
  vi.mocked(useReviewGuideWriter).mockReturnValue({
    query: { isPending: false, error: null } as never,
    data: { guide: threeStopGuide, run: null, currentHeadSha: "head" },
    running: false,
    canWrite: false,
    write: async () => {},
  });
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "j", command: "thread.jump.1", when: "rightPanelOpen" },
  ]);
  const get = appAtomRegistry.get.bind(appAtomRegistry);
  using _keybindings = vi
    .spyOn(appAtomRegistry, "get")
    .mockImplementation(((atom: Parameters<typeof get>[0]) =>
      atom === primaryServerKeybindingsAtom ? keybindings : get(atom)) as typeof get);
  await using screen = await render(
    <PullRequestGuideTab
      environmentId={EnvironmentId.make("environment")}
      reference={{ ...reference, number: 2 }}
      guidesEnabled
      headSha="head"
      baseBranch="main"
      projectionQuery={{
        data: threeStopGuide.projections!,
        error: null,
        isPending: false,
        refresh: () => {},
      }}
      title="Test pull request"
      workspaceRoot="/workspace"
      active
      getShortcutContext={() => ({ ...getShortcutContext(), rightPanelOpen: true })}
      canComment={false}
      rangeComments={false}
      completionScope={null}
      onAskAboutLines={null}
      onAskAboutStop={null}
      onFinishReview={null}
      onOpenFile={() => {}}
    />,
  );
  await expect.element(screen.getByText("Prose for the first stop.")).toBeVisible();

  // The thread's own panel state decides the binding, and a focused button skips the composer.
  const russianJ = new KeyboardEvent("keydown", {
    key: "о",
    code: "KeyJ",
    bubbles: true,
    cancelable: true,
  });
  const nextStop = screen.getByRole("button", { name: "Next stop" }).element();
  (nextStop as HTMLElement).focus();
  nextStop.dispatchEvent(russianJ);
  expect(russianJ.defaultPrevented).toBe(false);
  await expect.element(screen.getByText("Prose for the first stop.")).toBeVisible();
});
