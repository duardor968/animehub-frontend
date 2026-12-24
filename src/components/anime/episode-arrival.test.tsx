import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Suspense, use, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecentEpisodes } from "../home/recent-episodes";
import { EpisodeArrival } from "./episode-arrival";
import { EpisodeBrowser } from "./episode-browser";

vi.mock("../anime-image", () => ({ AnimeImage: () => null }));
vi.mock("../downloads/episode-download-button", () => ({
  EpisodeDownloadButton: () => null,
}));
vi.mock("../downloads/download-provider", () => ({
  MAX_JOB_EPISODES: 5000,
  useDownloads: () => ({ getRequestStatus: () => undefined, dockSlot: null }),
}));
// Next's Link as it navigates: tells its page, then the URL changes.
vi.mock("next/link", () => ({
  default: ({
    href,
    onNavigate,
    children,
  }: {
    href: string;
    onNavigate?: () => void;
    children: ReactNode;
  }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        onNavigate?.();
        window.history.pushState(null, "", href);
      }}
    >
      {children}
    </a>
  ),
}));

const HOME_OFFSET = 900;
const EPISODE_OFFSET = 640;
let scrollY = 0;
/** The page's offset each time code moved it. */
let moves: number[] = [];

beforeEach(() => {
  scrollY = HOME_OFFSET;
  moves = [];
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => scrollY);
  vi.spyOn(window, "scrollTo").mockImplementation(((
    options: ScrollToOptions,
  ) => {
    moves.push((scrollY = options.top ?? scrollY));
  }) as typeof window.scrollTo);
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    expect(this.id).toBe("episodio-3");
    moves.push((scrollY = EPISODE_OFFSET));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

/** Follows the card of an episode from the home, scrolled down. */
function followCard(number = 3) {
  const home = render(
    <RecentEpisodes
      episodes={[
        {
          anime: {
            id: "1",
            slug: "a",
            title: "Show A",
            status: "AIRING",
            mature: false,
          },
          episode: { id: "e", number, title: null, publishedAt: null },
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("link"));
  home.unmount();
}

/** The anime's page behind its skeleton, and what shows its episodes. */
async function openAnime() {
  let show = () => {};
  const loaded = new Promise<void>((resolve) => (show = resolve));
  function Episodes() {
    use(loaded);
    return (
      <EpisodeBrowser
        slug="a"
        title="Show A"
        initial={[3, 2, 1].map((number) => ({ id: `e${number}`, number }))}
        totalRecords={3}
        firstNumber={1}
        lastNumber={3}
      />
    );
  }
  await act(async () => {
    render(
      <EpisodeArrival>
        <Suspense fallback="Cargando">
          <Episodes />
        </Suspense>
      </EpisodeArrival>,
    );
  });
  return async () => {
    await act(async () => show());
    await screen.findByRole("list");
  };
}

describe("arriving at an episode", () => {
  it("shows the skeleton from the top, then the episode of the link", async () => {
    followCard();
    const showEpisodes = await openAnime();
    expect(screen.getByText("Cargando")).toBeTruthy();
    expect(moves).toEqual([0]);
    await showEpisodes();
    expect(moves).toEqual([0, EPISODE_OFFSET]);
  });

  it("leaves a reader who scrolled while it loaded where they are", async () => {
    followCard();
    const showEpisodes = await openAnime();
    scrollY = 200;
    await showEpisodes();
    expect(moves).toEqual([0]);
  });

  it("stays at the top when the anime has no such episode", async () => {
    followCard(99);
    const showEpisodes = await openAnime();
    await showEpisodes();
    expect(moves).toEqual([0]);
  });

  it.each([0, 300])(
    "keeps the place Back restores, %i px down",
    async (restored) => {
      followCard();
      const showEpisodes = await openAnime();
      await showEpisodes();
      cleanup();
      moves = [];
      scrollY = restored;
      const showAgain = await openAnime();
      await showAgain();
      expect(moves).toEqual([]);
    },
  );

  it("forgets a link left for another page before it opened", async () => {
    followCard();
    window.history.replaceState(null, "", "/anime/b");
    const showEpisodes = await openAnime();
    await showEpisodes();
    expect(moves).toEqual([]);
  });
});
