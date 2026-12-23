import { apiFetch, isApiNotFoundError, type AnimeResponse } from "./client";

export const ANIME_REVALIDATE_SECONDS = 300;

type FetchAnime = (path: string) => Promise<AnimeResponse>;

const fetchAnime: FetchAnime = (path) =>
  apiFetch<AnimeResponse>(path, {
    next: { revalidate: ANIME_REVALIDATE_SECONDS },
  });

export async function loadAnime(
  slug: string,
  fetcher: FetchAnime = fetchAnime,
): Promise<AnimeResponse | null> {
  try {
    return await fetcher(`/anime/${encodeURIComponent(slug)}`);
  } catch (error) {
    if (isApiNotFoundError(error)) return null;
    throw error;
  }
}
