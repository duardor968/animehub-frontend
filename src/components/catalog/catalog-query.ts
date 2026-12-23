import { cache } from "react";
import { apiFetch, type CatalogResponse } from "@/lib/api/client";
import {
  catalogApiYearBounds,
  getYearBounds,
  normalizeCatalogParams,
  toCatalogApiParams,
  type CatalogScope,
} from "./catalog-filter-params";

export type PageSearchParams = Record<string, string | string[] | undefined>;

export function toSearchParams(values: PageSearchParams): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    (Array.isArray(value) ? value : value ? [value] : []).forEach((entry) =>
      params.append(key, entry),
    );
  return params;
}

export const CATALOG_REVALIDATE_SECONDS = 120;

/**
 * One catalog request per render: generateMetadata and the page share it.
 * Keyed by the API query string. A healthy cold query answers in about 2 s;
 * when the source hangs the API keeps retrying for over 30 s, so the page
 * gives up first and shows the error view with its retry.
 */
export const loadCatalog = cache((query: string) =>
  apiFetch<CatalogResponse>(
    `/catalog?${query}`,
    { next: { revalidate: CATALOG_REVALIDATE_SECONDS } },
    false,
    {
      timeoutMs: 15_000,
    },
  ),
);

/**
 * Loads the requested catalog or search page; `params` is its canonical query,
 * limited to the formats and genres the source offers.
 */
export async function resolveCatalog(
  incoming: URLSearchParams,
  scope: CatalogScope,
) {
  const request = normalizeCatalogParams(incoming, catalogApiYearBounds, {
    keepPage: true,
  });
  const page = Number(request.get("page") ?? 1);
  const response = await loadCatalog(
    toCatalogApiParams(request, scope, { page }).toString(),
  );
  const bounds = getYearBounds(response.meta.years);
  // From `incoming`, not `request`: with the source's genre list, a
  // hand-edited `genre=x&genre=accion` keeps `accion` instead of nothing.
  const params = normalizeCatalogParams(incoming, bounds, {
    keepPage: true,
    allowedCategories: new Set(
      response.meta.categories.map((category) => category.slug),
    ),
    allowedGenres: new Set(response.meta.genres.map((genre) => genre.slug)),
  });
  return { params, response, bounds, page };
}

/**
 * The page asked for lies past the end of a list the source cut short
 * (`capped`): it shows where the list ends instead of works. An empty result
 * set is not one: it shows its empty state.
 */
export function pastCappedEnd(meta: {
  page: number;
  totalPages: number;
  capped?: boolean;
}) {
  return meta.capped === true && meta.page > meta.totalPages;
}

/** Same keys and values, ignoring the order of the keys. */
export function sameSearchParams(a: URLSearchParams, b: URLSearchParams) {
  const left = new URLSearchParams(a);
  const right = new URLSearchParams(b);
  left.sort();
  right.sort();
  return left.toString() === right.toString();
}

/**
 * Where a request for a page past the end should go: the last page with
 * results (or the first page when there are none). Null when in range, and
 * past the source's cap (`capped`), where the page says the list ends there.
 */
export function outOfRangeParams(
  params: URLSearchParams,
  { totalPages, capped }: { totalPages: number; capped?: boolean },
): URLSearchParams | null {
  const page = Number(params.get("page") ?? 1);
  const lastPage = Math.max(1, totalPages);
  if (page <= lastPage || capped) return null;
  const next = new URLSearchParams(params);
  if (lastPage > 1) next.set("page", String(lastPage));
  else next.delete("page");
  return next;
}
