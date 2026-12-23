import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { LazyOverlayBoundary, RetryableLazy } from "./lazy-overlay-boundary";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("LazyOverlayBoundary + RetryableLazy", () => {
  it("isolates a failed lazy chunk and recovers on retry without crashing the page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let shouldFail = true;
    const load = vi.fn(async () => {
      if (shouldFail) throw new Error("ChunkLoadError");
      return function LoadedOverlay({ label }: { label: string }) {
        return <div role="dialog">{label}</div>;
      };
    });
    const onError = vi.fn();

    function Host() {
      const [attempt, setAttempt] = useState(0);
      return (
        <div>
          <p>Page stays alive</p>
          <LazyOverlayBoundary
            resetKey={attempt}
            onError={onError}
            fallback={() => (
              <button
                type="button"
                onClick={() => {
                  shouldFail = false;
                  setAttempt((n) => n + 1);
                }}
              >
                Reintentar
              </button>
            )}
          >
            <RetryableLazy
              load={load}
              attempt={attempt}
              componentProps={{ label: "Preferencias" }}
            />
          </LazyOverlayBoundary>
        </div>
      );
    }

    render(<Host />);

    const retryButton = await screen.findByRole("button", {
      name: "Reintentar",
    });
    expect(screen.getByText("Page stays alive")).toBeVisible();
    expect(onError).toHaveBeenCalledTimes(1);

    fireEvent.click(retryButton);
    expect(await screen.findByRole("dialog")).toHaveTextContent("Preferencias");
    expect(load).toHaveBeenCalledTimes(2);
  });
});
