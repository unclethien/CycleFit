import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InboxScreen } from "@/features/inspiration/inbox-screen";
import { InspirationError } from "@/lib/inspiration/client";
import type * as InspirationClient from "@/lib/inspiration/client";
import type { InspirationListItem } from "@/lib/inspiration/contract";

/**
 * `/inspiration` — the queue, and the one worker that drains it.
 *
 * The screen's two claims worth pinning: it will not post an empty submission,
 * and it drives processing itself. There is no daemon behind this feature, so
 * "a drain is posted while something is waiting, once per set of waiting
 * entries, and not at all for an entry no worker could claim" is behaviour of
 * the component rather than of the server — which is exactly why it is
 * asserted here.
 *
 * The client module is mocked rather than `fetch`: what matters at this level is
 * which call the screen makes with which argument, and the wire shapes have
 * their own tests on the route side.
 */

const api = vi.hoisted(() => ({
  listInspirations: vi.fn(),
  getInspiration: vi.fn(),
  postInspirationUrl: vi.fn(),
  postInspirationUpload: vi.fn(),
  postDrain: vi.fn(),
  postCandidateName: vi.fn(),
  postCandidateDecision: vi.fn(),
  deleteInspiration: vi.fn(),
}));

/**
 * The functions are stubbed; `InspirationError` is not. The screens branch on
 * that class, so a mock that replaced it would test a branch that cannot run.
 */
vi.mock("@/lib/inspiration/client", async (importOriginal) => ({
  ...(await importOriginal<typeof InspirationClient>()),
  ...api,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/inspiration",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const QUEUED = "01936b3c-0000-7000-8000-0000000f0001";
const ANALYSING = "01936b3c-0000-7000-8000-0000000f0002";
const REVIEW = "01936b3c-0000-7000-8000-0000000f0003";
const NEEDS_UPLOAD = "01936b3c-0000-7000-8000-0000000f0004";
const FAILED = "01936b3c-0000-7000-8000-0000000f0005";

function entry(overrides: Partial<InspirationListItem> = {}): InspirationListItem {
  return {
    id: REVIEW,
    status: "needs_review",
    title: "Bulgarian split squat",
    sourceUrl: null,
    resolver: "upload",
    needsUpload: false,
    failureReason: null,
    createdAt: "2026-09-08T12:00:00.000Z",
    media: {
      kind: "image",
      url: "/media/inspirations/one/abc.png",
      durationSeconds: null,
      width: 1,
      height: 1,
    },
    candidates: { total: 1, pendingReview: 1 },
    ...overrides,
  };
}

/** A 1×1 PNG, the smallest real file a form can carry. */
function pngFile(name = "clip.png"): File {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });
}

function renderInbox(
  items: InspirationListItem[],
  options: { aiEnabled?: boolean } = {},
): void {
  api.listInspirations.mockResolvedValue(items);

  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <InboxScreen initialItems={items} aiEnabled={options.aiEnabled ?? false} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.postDrain.mockResolvedValue([]);
  api.postInspirationUrl.mockResolvedValue(entry());
  api.postInspirationUpload.mockResolvedValue(entry());
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("inspiration inbox", () => {
  it("will not submit without a link or a file, and posts the link once given one", async () => {
    const user = userEvent.setup();
    renderInbox([]);

    const submit = screen.getByTestId("inspiration-submit");
    expect(submit.getAttribute("disabled")).not.toBeNull();

    await user.type(
      screen.getByTestId("inspiration-url"),
      "https://example.test/a.mp4",
    );
    expect(
      screen.getByTestId("inspiration-submit").getAttribute("disabled"),
    ).toBeNull();

    await user.click(screen.getByTestId("inspiration-submit"));

    await waitFor(() => {
      expect(api.postInspirationUrl).toHaveBeenCalledWith(
        "https://example.test/a.mp4",
        null,
      );
    });
    expect(api.postInspirationUpload).not.toHaveBeenCalled();
  });

  it("sends a title typed for a link with the link", async () => {
    const user = userEvent.setup();
    renderInbox([]);

    await user.type(
      screen.getByTestId("inspiration-url"),
      "https://example.test/b.mp4",
    );
    await user.type(screen.getByTestId("inspiration-title"), "  Banded pull-apart ");
    await user.click(screen.getByTestId("inspiration-submit"));

    await waitFor(() => {
      expect(api.postInspirationUrl).toHaveBeenCalledWith(
        "https://example.test/b.mp4",
        "Banded pull-apart",
      );
    });
  });

  it("posts a chosen file with the optional title instead of a link", async () => {
    const user = userEvent.setup();
    renderInbox([]);

    await user.upload(screen.getByTestId("inspiration-file"), pngFile());
    await user.type(screen.getByTestId("inspiration-title"), "Air squat");
    await user.click(screen.getByTestId("inspiration-submit"));

    await waitFor(() => {
      expect(api.postInspirationUpload).toHaveBeenCalledTimes(1);
    });
    const [input] = api.postInspirationUpload.mock.calls[0] as [
      { file: File; title: string | null },
    ];
    expect(input.file.name).toBe("clip.png");
    expect(input.title).toBe("Air squat");
    expect(api.postInspirationUrl).not.toHaveBeenCalled();
  });

  it("names the cap when the file was refused as too large", async () => {
    const user = userEvent.setup();
    api.postInspirationUpload.mockRejectedValue(
      new InspirationError(
        413,
        "That file is larger than the inbox accepts.",
        "too_large",
      ),
    );
    renderInbox([]);

    await user.upload(screen.getByTestId("inspiration-file"), pngFile("huge.png"));
    await user.click(screen.getByTestId("inspiration-submit"));

    await waitFor(() => {
      expect(screen.getByTestId("inspiration-submit-error").textContent).toContain(
        "60 MB",
      );
    });
    expect(screen.getByTestId("inspiration-submit-error").textContent).toContain(
      "12 MB",
    );
  });

  it("says what each entry's state is in words", () => {
    renderInbox([
      entry({
        id: QUEUED,
        status: "pending",
        candidates: { total: 0, pendingReview: 0 },
      }),
      entry({ id: ANALYSING, status: "processing" }),
      entry({ id: REVIEW, status: "needs_review" }),
      entry({
        id: NEEDS_UPLOAD,
        status: "pending",
        needsUpload: true,
        sourceUrl: "https://www.instagram.com/reel/abc/",
        title: null,
        media: null,
        candidates: { total: 0, pendingReview: 0 },
      }),
      entry({ id: FAILED, status: "failed", failureReason: "media_unreadable" }),
    ]);

    expect(screen.getByTestId(`inspiration-status-${QUEUED}`).textContent).toBe(
      "Waiting",
    );
    expect(screen.getByTestId(`inspiration-status-${ANALYSING}`).textContent).toBe(
      "Analysing",
    );
    expect(screen.getByTestId(`inspiration-status-${REVIEW}`).textContent).toBe(
      "Needs your review",
    );
    expect(screen.getByTestId(`inspiration-status-${NEEDS_UPLOAD}`).textContent).toBe(
      "Needs upload",
    );
    expect(screen.getByTestId(`inspiration-status-${FAILED}`).textContent).toBe(
      "Failed",
    );

    // No title, so the card is named by the host it came from.
    expect(
      screen.getByTestId(`inspiration-item-${NEEDS_UPLOAD}`).textContent,
    ).toContain("instagram.com");
    // An entry with candidates says how many are still waiting.
    expect(screen.getByTestId(`inspiration-item-${REVIEW}`).textContent).toContain(
      "1 to review",
    );
  });

  it("asks for the file on an entry the resolvers could not fetch", async () => {
    const user = userEvent.setup();
    renderInbox([
      entry({
        id: NEEDS_UPLOAD,
        status: "pending",
        needsUpload: true,
        sourceUrl: "https://www.instagram.com/reel/abc/",
        media: null,
        candidates: { total: 0, pendingReview: 0 },
      }),
    ]);

    const prompt = within(screen.getByTestId(`inspiration-upload-${NEEDS_UPLOAD}`));
    await user.upload(
      prompt.getByLabelText("Attach the media for this link"),
      pngFile("reel.png"),
    );
    await user.click(prompt.getByRole("button", { name: "Attach file" }));

    await waitFor(() => {
      expect(api.postInspirationUpload).toHaveBeenCalledTimes(1);
    });
    const [input] = api.postInspirationUpload.mock.calls[0] as [
      { inspirationId: string },
    ];
    expect(input.inspirationId).toBe(NEEDS_UPLOAD);
  });

  it("explains the name-it path when this deployment has no model", () => {
    renderInbox([], { aiEnabled: false });

    expect(screen.getByTestId("inspiration-ai-off").textContent).toContain(
      "you name the exercise yourself",
    );
    expect(screen.queryByTestId("inspiration-ai-note")).toBeNull();
  });

  it("promises a review rather than an addition when there is a model", () => {
    renderInbox([], { aiEnabled: true });

    expect(screen.getByTestId("inspiration-ai-note").textContent).toContain(
      "Nothing is added to your library until you say so",
    );
    expect(screen.queryByTestId("inspiration-ai-off")).toBeNull();
  });

  it("drains once for an entry that is waiting to be analysed", async () => {
    renderInbox([entry({ id: QUEUED, status: "pending" })]);

    await waitFor(() => {
      expect(api.postDrain).toHaveBeenCalledTimes(1);
    });

    // The same waiting entry must not be asked for again: a drain that changed
    // nothing would otherwise be retried for as long as the screen is open.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.postDrain).toHaveBeenCalledTimes(1);
  });

  it("does not drain for a link that is waiting on the reader", async () => {
    renderInbox([
      entry({
        id: NEEDS_UPLOAD,
        status: "pending",
        needsUpload: true,
        media: null,
        candidates: { total: 0, pendingReview: 0 },
      }),
      entry({ id: REVIEW, status: "needs_review" }),
    ]);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.postDrain).not.toHaveBeenCalled();
  });

  it("says the inbox is empty rather than showing an empty list", () => {
    renderInbox([]);

    expect(screen.getByTestId("inspiration-empty").textContent).toContain(
      "Nothing saved yet",
    );
  });
});
