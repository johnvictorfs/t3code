import {
  EnvironmentId,
  ProjectId,
  type PullRequestRef,
  type PullRequestReviewGuide,
} from "@t3tools/contracts";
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
import { render } from "../../../test/render";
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
        changes: [{ id: "table:1", status: "added", label: "products" }],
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
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
      modelPickerOpen: false,
    }),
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

  const tree = (maximizedAway: boolean) => (
    <>
      <ChatBeside composerKeys={composerKeys} maximizedAway={maximizedAway} />
      <PullRequestGuideTab
        guidesEnabled
        headSha="head"
        baseBranch="main"
        projectionQuery={{
          data: {
            ...threeStopGuide.projections!,
            files: ["index.ts", "schema.prisma"],
            viewers: [{ id: "schema", title: "Prisma schema" }],
          },
          error: null,
          isPending: false,
          refresh: () => {},
        }}
        environmentId={EnvironmentId.make("environment")}
        reference={reference}
        title="Test pull request"
        workspaceRoot="/workspace"
        active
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
  await using screen = await render(tree(true));
  await expect.element(screen.getByText("Interactive")).toBeVisible();
  await expect.element(screen.getByText("+ calculateTotal")).toBeVisible();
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
  await expect.element(screen.getByText("products")).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Prisma schema" })).toBeVisible();
  await userEvent.click(screen.getByRole("img", { name: "Prisma schema" }));
  const viewport = page.getByRole("region", { name: "Prisma schema, zoomable image" });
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
  await userEvent.keyboard("a");
  expect(composerKeys).toEqual(["a"]);
});
