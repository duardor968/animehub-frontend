import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadAnime } from "@/lib/api/anime";
import {
  ApiResponseError,
  apiFetch,
  type AnimeResponse,
  type EpisodePageResponse,
} from "@/lib/api/client";
import AnimePage, { generateMetadata } from "./page";

vi.mock("@/lib/api/anime", () => ({ loadAnime: vi.fn() }));
vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  apiFetch: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not-found");
  },
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

const anime: AnimeResponse = {
  data: {
    id: "naruto",
    slug: "naruto-shippuuden",
    title: "Naruto Shippuuden",
    synopsis: "An anime synopsis.",
    status: "FINISHED",
    mature: false,
    sourceUrl: "https://animeav1.com/media/naruto-shippuuden",
    genres: [],
    relations: [],
    incomingRelations: [],
  },
  meta: {
    fetchedAt: "2026-10-26T12:00:00.000Z",
    nextRefreshAt: "2026-10-27T12:00:00.000Z",
    stale: false,
  },
};
const episodes: EpisodePageResponse = {
  data: [{ id: "episode-151", number: 151 }],
  meta: {
    page: 4,
    perPage: 50,
    totalPages: 10,
    totalRecords: 500,
    firstNumber: 1,
    lastNumber: 500,
  },
};
const props = (page?: string | string[], orden?: string) => ({
  params: Promise.resolve({ slug: anime.data.slug }),
  searchParams: Promise.resolve({ page, orden }),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadAnime).mockResolvedValue(anime);
  vi.mocked(apiFetch).mockResolvedValue(episodes);
});

describe("anime episode page metadata", () => {
  it.each([
    [undefined, false, 1],
    ["1", false, 1],
    ["invalid", false, 1],
    ["-3", false, 1],
    ["4", true, 4],
    [["4", "8"], true, 4],
  ] as [string | string[] | undefined, boolean, number][])(
    "canonicalizes page %s to the clean anime URL",
    async (raw, isVariant, page) => {
      const metadata = await generateMetadata(props(raw));
      expect(metadata.alternates?.canonical).toBe("/anime/naruto-shippuuden");
      expect(metadata.openGraph?.url).toBe("/anime/naruto-shippuuden");
      expect(metadata.robots).toEqual(
        isVariant ? { index: false, follow: true } : undefined,
      );
      expect(apiFetch).toHaveBeenCalledWith(
        `/anime/naruto-shippuuden/episodes?page=${page}`,
        { next: { revalidate: 120 } },
      );
    },
  );

  it("canonicalizes airing series and non-default order variants to the clean URL", async () => {
    vi.mocked(loadAnime).mockResolvedValue({
      ...anime,
      data: { ...anime.data, status: "AIRING" },
    });
    const defaultMeta = await generateMetadata(props());
    expect(defaultMeta.alternates?.canonical).toBe("/anime/naruto-shippuuden");
    expect(defaultMeta.robots).toBeUndefined();

    const orderedMeta = await generateMetadata(props(undefined, "primeros"));
    expect(orderedMeta.alternates?.canonical).toBe("/anime/naruto-shippuuden");
    expect(orderedMeta.robots).toEqual({ index: false, follow: true });
  });

  it("does not create a canonical for an unknown anime", async () => {
    vi.mocked(loadAnime).mockResolvedValue(null);
    vi.mocked(apiFetch).mockRejectedValue(new ApiResponseError(404, "missing"));
    expect(await generateMetadata(props("4"))).toEqual({
      title: "Anime no encontrado",
    });
    await expect(AnimePage(props("4"))).rejects.toThrow("not-found");
  });

  describe.each([generateMetadata, AnimePage])("%s", (render) => {
    it("redirects an out-of-range page instead of emitting its canonical", async () => {
      await expect(render(props("10000"))).rejects.toThrow(
        "redirect:/anime/naruto-shippuuden?page=10#episodios",
      );
      expect(apiFetch).toHaveBeenCalledWith(
        "/anime/naruto-shippuuden/episodes?page=1000",
        { next: { revalidate: 120 } },
      );
    });

    it("keeps the fallback redirect for a rejected episode page", async () => {
      vi.mocked(apiFetch).mockRejectedValue(new ApiResponseError(400, "page"));
      await expect(render(props("4"))).rejects.toThrow(
        "redirect:/anime/naruto-shippuuden#episodios",
      );
    });

    it("preserves missing episodes as 404 and propagates service failures", async () => {
      vi.mocked(apiFetch).mockRejectedValue(
        new ApiResponseError(404, "missing"),
      );
      await expect(render(props("4"))).rejects.toThrow("not-found");
      const unavailable = new ApiResponseError(503, "unavailable");
      vi.mocked(apiFetch).mockRejectedValue(unavailable);
      await expect(render(props("4"))).rejects.toBe(unavailable);
    });
  });
});
