import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ExportHistorySection } from "@/features/settings/export-history-section";

/**
 * The Settings row that downloads the workout history.
 *
 * What is worth proving at this layer: it asks the export route, hands the
 * browser a file named as the server named it only once the whole body is in,
 * shows the server's sentence when the download is refused instead of saving
 * anything, and says it needs a connection while offline without sending.
 */

const sync = vi.hoisted(() => ({
  state: { initialized: true, reachable: true, pendingCount: 0, failedCount: 0 },
}));
vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

const CSV = "﻿Date,Exercise\r\n2026-11-03,Bench Press\r\n";

let saved: { download: string; href: string }[] = [];
let blobs: Blob[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

function csvResponse(): Response {
  return new Response(CSV, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="cyclefit-workouts-2026-12-12.csv"',
    },
  });
}

function row(): HTMLButtonElement {
  return screen.getByTestId("export-history") as HTMLButtonElement;
}

beforeEach(() => {
  sync.state.reachable = true;
  saved = [];
  blobs = [];
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return `blob:http://localhost/${String(blobs.length)}`;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ download: this.download, href: this.href });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ExportHistorySection", () => {
  it("downloads the history file under the name the server gave it", async () => {
    fetchMock.mockResolvedValue(csvResponse());
    render(<ExportHistorySection />);

    expect(row().disabled).toBe(false);
    expect(row().textContent).toContain("Download workout history");

    fireEvent.click(row());

    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/settings/export/workouts");
    expect(saved[0]).toEqual({
      download: "cyclefit-workouts-2026-12-12.csv",
      href: "blob:http://localhost/1",
    });
    // The byte-order mark goes back on, so Excel reads the file as UTF-8. A
    // text decode would drop it, so the bytes are read instead.
    const bytes = new Uint8Array((await blobs[0]?.arrayBuffer()) ?? new ArrayBuffer(0));
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toBe(CSV.slice(1));
    expect(blobs[0]?.type).toBe("text/csv;charset=utf-8");
    expect(screen.getByTestId("export-history-saved").textContent).toContain(
      "cyclefit-workouts-2026-12-12.csv",
    );
    // The link it clicked is not left behind in the page.
    expect(document.querySelectorAll("a[download]")).toHaveLength(0);
  });

  it("says it needs a connection while offline, and sends nothing", () => {
    sync.state.reachable = false;
    render(<ExportHistorySection />);

    expect(row().disabled).toBe(true);
    expect(row().textContent).toContain("Downloading your history needs a connection.");

    fireEvent.click(row());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it("shows the server's reason and saves nothing when the download is refused", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "internal_error",
            message: "Your history could not be read just now.",
          },
        }),
        { status: 500, headers: { "content-type": "application/json" } },
      ),
    );
    render(<ExportHistorySection />);

    fireEvent.click(row());

    const alert = await screen.findByTestId("export-history-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe("Your history could not be read just now.");
    expect(saved).toHaveLength(0);
    expect(row().disabled).toBe(false);
  });

  it("does not save an answer that is not the history file", async () => {
    fetchMock.mockResolvedValue(
      new Response("<html>Bad gateway</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    render(<ExportHistorySection />);

    fireEvent.click(row());

    expect((await screen.findByTestId("export-history-error")).textContent).toContain(
      "not your history file",
    );
    expect(saved).toHaveLength(0);
  });

  it("says CycleFit could not be reached when the request never got an answer", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<ExportHistorySection />);

    fireEvent.click(row());

    expect((await screen.findByTestId("export-history-error")).textContent).toBe(
      "Could not reach CycleFit. Check your connection and try again.",
    );
    expect(saved).toHaveLength(0);
  });

  it("sends one request for two quick taps", async () => {
    let answer: (response: Response) => void = () => undefined;
    fetchMock.mockReturnValue(
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    );
    render(<ExportHistorySection />);

    fireEvent.click(row());
    fireEvent.click(row());
    expect(row().textContent).toContain("Preparing your file…");

    answer(csvResponse());
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("mentions coach conversations only where the coach exists", () => {
    // Where AI is off there is no coach, so naming its conversations as left
    // out would describe something the person never had.
    const { unmount } = render(<ExportHistorySection aiEnabled={false} />);
    const off = screen.getByText(/A CSV file with one row per set/).textContent;
    expect(off).toContain("Plans and check-ins are not included.");
    expect(off).not.toContain("coach");
    unmount();

    render(<ExportHistorySection aiEnabled />);
    expect(screen.getByText(/A CSV file with one row per set/).textContent).toContain(
      "Plans, check-ins and coach conversations are not included.",
    );
  });
});
