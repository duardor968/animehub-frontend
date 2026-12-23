import http from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
  installCacheControlStatusGuard,
  NO_STORE_CACHE_CONTROL,
  sanitizeCacheControlHeader,
} from "./http-cache-guard";

describe("sanitizeCacheControlHeader", () => {
  it("preserves public cacheable headers on 200 and 304", () => {
    const header = "public, max-age=0, s-maxage=60, stale-while-revalidate=120";
    expect(sanitizeCacheControlHeader(200, header)).toBeUndefined();
    expect(sanitizeCacheControlHeader(304, header)).toBeUndefined();
  });

  it("forces no-store on 404 and 5xx regardless of pre-set headers", () => {
    const header = "public, max-age=0, s-maxage=60, stale-while-revalidate=120";
    expect(sanitizeCacheControlHeader(404, header)).toBe(
      NO_STORE_CACHE_CONTROL,
    );
    expect(sanitizeCacheControlHeader(500, header)).toBe(
      NO_STORE_CACHE_CONTROL,
    );
    expect(sanitizeCacheControlHeader(503, undefined)).toBe(
      NO_STORE_CACHE_CONTROL,
    );
  });

  it("strips shared caching from temporary redirects while keeping private headers", () => {
    expect(
      sanitizeCacheControlHeader(
        307,
        "public, max-age=0, s-maxage=120, stale-while-revalidate=300",
      ),
    ).toBe(NO_STORE_CACHE_CONTROL);
    expect(
      sanitizeCacheControlHeader(307, "private, no-cache"),
    ).toBeUndefined();
  });
});

describe("installCacheControlStatusGuard", () => {
  function createFakeTarget() {
    const headers = new Map<string, string | string[]>();
    const writeHeadSpy = vi.fn(function (
      this: unknown,
      statusCode: number,
      ...args: unknown[]
    ) {
      return { statusCode, args };
    });
    const target = {
      getHeader(name: string) {
        return headers.get(name.toLowerCase());
      },
      setHeader(name: string, value: string | string[]) {
        headers.set(name.toLowerCase(), value);
      },
      removeHeader(name: string) {
        headers.delete(name.toLowerCase());
      },
      writeHead: writeHeadSpy,
    } as unknown as typeof http.ServerResponse.prototype;
    installCacheControlStatusGuard(target);
    return { target, headers, writeHeadSpy };
  }

  it("rewrites pre-set public Cache-Control on 404 and 500, but leaves 200 alone", () => {
    const { target, headers } = createFakeTarget();
    const res = Object.create(target) as http.ServerResponse;

    res.setHeader(
      "Cache-Control",
      "public, max-age=0, s-maxage=60, stale-while-revalidate=120",
    );
    res.writeHead(200);
    expect(headers.get("cache-control")).toBe(
      "public, max-age=0, s-maxage=60, stale-while-revalidate=120",
    );

    res.writeHead(404);
    expect(headers.get("cache-control")).toBe(NO_STORE_CACHE_CONTROL);

    res.setHeader(
      "Cache-Control",
      "public, max-age=0, s-maxage=120, stale-while-revalidate=300",
    );
    res.writeHead(500);
    expect(headers.get("cache-control")).toBe(NO_STORE_CACHE_CONTROL);
  });

  it("rewrites headers passed directly to writeHead as object or array", () => {
    const { target, writeHeadSpy } = createFakeTarget();
    const res = Object.create(target) as http.ServerResponse;

    res.writeHead(404, {
      "Cache-Control": "public, s-maxage=60",
      "Content-Type": "text/html",
    });
    expect(writeHeadSpy).toHaveBeenLastCalledWith(404, {
      "Cache-Control": NO_STORE_CACHE_CONTROL,
      "Content-Type": "text/html",
    });

    res.writeHead(500, "Internal Server Error", [
      "Cache-Control",
      "public, s-maxage=120",
    ]);
    expect(writeHeadSpy).toHaveBeenLastCalledWith(
      500,
      "Internal Server Error",
      ["Cache-Control", NO_STORE_CACHE_CONTROL],
    );
  });
});
