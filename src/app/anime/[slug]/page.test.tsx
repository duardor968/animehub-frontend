import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server.edge";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadAnime } from "@/lib/api/anime";
import {
  ApiResponseError,
  apiFetch,
  type AnimeResponse,
  type EpisodePageResponse,
} from "@/lib/api/client";
import { AnimeSkeleton } from "./anime-skeleton";
import AnimePage, { generateMetadata } from "./page";

vi.mock("@/lib/api/anime", () => ({ loadAnime: vi.fn() }));
vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  apiFetch: vi.fn(),
}));
const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => incoming.headers }));
vi.mock("@/components/anime/episode-browser", () => ({
  EpisodeBrowser: ({ initial }: { initial: { number: number }[] }) =>
    `Episodios: ${initial.map((episode) => episode.number).join(", ")}`,
  MovieDownloadButton: () => null,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not-found");
  },
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
  useRouter: () => ({ refresh: () => {} }),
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
  incoming.headers = new Headers();
});

/** What Next's router sends when it leaves `from`. */
const navigation = (from: string) =>
  new Headers({
    "sec-fetch-dest": "empty",
    referer: `https://animehub.test${from}`,
  });

/** The page's first HTML, as a browser gets it before the rest streams in.
 *  Rejects where Next would answer an error status. */
async function firstHtml(page = props()) {
  const stream = await renderToReadableStream(await AnimePage(page), {
    onError: () => {},
  });
  const { value } = await stream.getReader().read();
  return new TextDecoder().decode(value);
}

/** An airing series: newest first, from the API's last page. */
function airing(lastPage: () => Promise<EpisodePageResponse>) {
  vi.mocked(loadAnime).mockResolvedValue({
    ...anime,
    data: { ...anime.data, status: "AIRING" },
  });
  vi.mocked(apiFetch).mockImplementation((path) =>
    path.endsWith("page=10") ? lastPage() : Promise.resolve(episodes),
  );
}

describe("anime episode page metadata", () => {
  it.each([
    [undefined, "", 1],
    ["1", "", 1],
    ["invalid", "", 1],
    ["-3", "", 1],
    ["4", "?page=4", 4],
    [["4", "8"], "?page=4", 4],
  ] as [string | string[] | undefined, string, number][])(
    "canonicalizes page %s to the rendered page",
    async (raw, suffix, page) => {
      const metadata = await generateMetadata(props(raw));
      expect(metadata.alternates?.canonical).toBe(
        `/anime/naruto-shippuuden${suffix}`,
      );
      expect(metadata.openGraph?.url).toBe(metadata.alternates?.canonical);
      expect(apiFetch).toHaveBeenCalledWith(
        `/anime/naruto-shippuuden/episodes?page=${page}`,
      );
    },
  );

  it("keeps the order out of the canonical, and every variant indexable", async () => {
    for (const [page, suffix] of [
      [undefined, ""],
      ["4", "?page=4"],
    ]) {
      const metadata = await generateMetadata(props(page, "recientes"));
      expect(metadata.alternates?.canonical).toBe(
        `/anime/naruto-shippuuden${suffix}`,
      );
      expect(metadata.robots).toBeUndefined();
    }
  });

  it("does not create a canonical for an unknown anime", async () => {
    vi.mocked(loadAnime).mockResolvedValue(null);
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
      );
    });

    it("keeps the fallback redirect for a rejected episode page", async () => {
      vi.mocked(apiFetch).mockRejectedValue(new ApiResponseError(400, "page"));
      await expect(render(props("4"))).rejects.toThrow(
        "redirect:/anime/naruto-shippuuden#episodios",
      );
    });

    it("preserves missing episodes as 404 and propagates the anime's failures", async () => {
      vi.mocked(apiFetch).mockRejectedValue(
        new ApiResponseError(404, "missing"),
      );
      await expect(render(props("4"))).rejects.toThrow("not-found");
      const unavailable = new ApiResponseError(503, "unavailable");
      vi.mocked(loadAnime).mockRejectedValue(unavailable);
      await expect(render(props("4"))).rejects.toBe(unavailable);
    });
  });
});

describe("anime episodes", () => {
  it("starts an airing series at its newest episodes", async () => {
    // 500 episodes: the newest 50 are the API's page 10.
    airing(async () => ({
      ...episodes,
      data: [499, 500].map((number) => ({ id: `${number}`, number })),
    }));
    expect(await firstHtml()).toContain("Episodios: 500, 499");
  });

  it("keeps a single page in the anime's order, as the browser does", async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      data: [1, 2].map((number) => ({ id: `${number}`, number })),
      meta: { ...episodes.meta, page: 1, totalPages: 1, totalRecords: 2 },
    });
    expect(await firstHtml(props(undefined, "recientes"))).toContain(
      "Episodios: 1, 2",
    );
  });

  it("fails the document, not just part of it, when its newest episodes fail", async () => {
    airing(() => Promise.reject(new ApiResponseError(503, "unavailable")));
    await expect(firstHtml()).rejects.toThrow("unavailable");
  });

  it("keeps the title and synopsis when only the episodes are unavailable", async () => {
    vi.mocked(apiFetch).mockRejectedValue(
      new ApiResponseError(503, "unavailable"),
    );
    expect((await generateMetadata(props())).title).toBe("Naruto Shippuuden");
    // Next answers the document with an error status and the browser shows
    // the page with the error inside its episodes.
    await expect(firstHtml()).rejects.toThrow("unavailable");
    // Within the site it streams: the page first, then its episodes' error.
    incoming.headers = navigation("/catalogo");
    const html = await firstHtml();
    expect(html).toContain("An anime synopsis.");
    expect(html).toContain("Cargando episodios");
  });

  it("shows the skeleton only when arriving from another page", async () => {
    const skeleton = async (headers: Headers) => {
      incoming.headers = headers;
      const { children } = (await AnimePage(props())).props as {
        children: ReactElement<{ fallback?: ReactElement }>;
      };
      return children.props.fallback?.type;
    };
    expect(await skeleton(navigation("/"))).toBe(AnimeSkeleton);
    expect(
      await skeleton(navigation("/anime/naruto-shippuuden?page=2")),
    ).toBeUndefined();
    // A document: a reload, a link from outside, a crawler.
    expect(
      await skeleton(new Headers({ "sec-fetch-dest": "document" })),
    ).toBeUndefined();
    expect(await skeleton(new Headers())).toBeUndefined();
  });
});
