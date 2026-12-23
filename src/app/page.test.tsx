import { afterEach, describe, expect, it, vi } from "vitest";
import { connection } from "next/server";
import { ApiResponseError } from "@/lib/api/client";
import { fetchHome } from "@/lib/api/home";
import HomePage from "./page";

vi.mock("@/lib/api/home", () => ({ fetchHome: vi.fn() }));
vi.mock("@/components/home/home-view", () => ({
  HomeBoundary: () => null,
  HomeView: () => null,
}));
vi.mock("next/server", () => ({
  connection: vi.fn(() => {
    throw new Error("dynamic-bailout");
  }),
}));

/** Renders what the page asks the server for. */
const renderHome = async () => {
  const { type: Home } = HomePage().props.children;
  return Home({});
};

const originalPhase = process.env.NEXT_PHASE;

afterEach(() => {
  vi.clearAllMocks();
  if (originalPhase === undefined) delete process.env.NEXT_PHASE;
  else process.env.NEXT_PHASE = originalPhase;
});

describe("HomePage", () => {
  it("rethrows on runtime fetch failure so ISR keeps the previous snapshot", async () => {
    delete process.env.NEXT_PHASE;
    const error = new ApiResponseError(429, "Too Many Requests", 60_000);
    vi.mocked(fetchHome).mockRejectedValue(error);
    await expect(renderHome()).rejects.toBe(error);
    expect(connection).not.toHaveBeenCalled();
  });

  it("bails out of static prerendering at build time when the API is unreachable", async () => {
    process.env.NEXT_PHASE = "phase-production-build";
    vi.mocked(fetchHome).mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(renderHome()).rejects.toThrow("dynamic-bailout");
    expect(connection).toHaveBeenCalledTimes(1);
  });
});
