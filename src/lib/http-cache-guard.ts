import http from "node:http";

export const NO_STORE_CACHE_CONTROL =
  "private, no-cache, no-store, max-age=0, must-revalidate";

const SHARED_CACHE_DIRECTIVE = /\b(?:public|s-maxage|stale-while-revalidate)\b/i;

function isSharedCacheable(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isSharedCacheable);
  return typeof value === "string" && SHARED_CACHE_DIRECTIVE.test(value);
}

/**
 * Strips shared/public Cache-Control headers on non-200/304 responses so
 * static `next.config.ts` route headers never allow 404, 5xx or temporary
 * redirect responses to be cached by CDNs or browsers.
 */
export function sanitizeCacheControlHeader(
  statusCode: number,
  currentValue: unknown,
): string | undefined {
  if (statusCode >= 400) return NO_STORE_CACHE_CONTROL;
  if (statusCode !== 200 && statusCode !== 304 && isSharedCacheable(currentValue))
    return NO_STORE_CACHE_CONTROL;
  return undefined;
}

function findHeaderKey(
  headers: http.OutgoingHttpHeaders,
  lowerName: string,
): string | undefined {
  return Object.keys(headers).find((key) => key.toLowerCase() === lowerName);
}

function rewriteHeaderObject(
  headers: http.OutgoingHttpHeaders,
  statusCode: number,
  fallbackValue: unknown,
): http.OutgoingHttpHeaders | undefined {
  const existingKey = findHeaderKey(headers, "cache-control");
  const current = existingKey !== undefined ? headers[existingKey] : fallbackValue;
  const replacement = sanitizeCacheControlHeader(statusCode, current);
  if (!replacement) return undefined;
  return {
    ...headers,
    [existingKey ?? "Cache-Control"]: replacement,
  };
}

function rewriteHeaderArray(
  headers: readonly string[],
  statusCode: number,
  fallbackValue: unknown,
): string[] | undefined {
  const next = [...headers];
  const index = next.findIndex(
    (entry, idx) => idx % 2 === 0 && entry.toLowerCase() === "cache-control",
  );
  const current = index >= 0 ? next[index + 1] : fallbackValue;
  const replacement = sanitizeCacheControlHeader(statusCode, current);
  if (!replacement) return undefined;
  if (index >= 0) next[index + 1] = replacement;
  else next.push("Cache-Control", replacement);
  return next;
}

const GUARD_INSTALLED = Symbol.for("animehub.httpCacheControlGuardInstalled");

type GuardedServerResponse = typeof http.ServerResponse.prototype & {
  [GUARD_INSTALLED]?: boolean;
};

/**
 * Wraps `http.ServerResponse.prototype.writeHead` once per Node process so
 * every response (both `next start` and standalone `server.js`) enforces
 * status-aware `Cache-Control` before headers flush to the socket.
 */
export function installCacheControlStatusGuard(
  target: GuardedServerResponse = http.ServerResponse.prototype,
): void {
  if (target[GUARD_INSTALLED]) return;
  target[GUARD_INSTALLED] = true;

  const originalWriteHead = target.writeHead as (
    this: http.ServerResponse,
    statusCode: number,
    ...args: unknown[]
  ) => http.ServerResponse;
  target.writeHead = function guardedWriteHead(
    this: http.ServerResponse,
    statusCode: number,
    ...rest: unknown[]
  ) {
    const existing = this.getHeader("cache-control");
    let statusMessage: string | undefined;
    let headersArg:
      | http.OutgoingHttpHeaders
      | readonly string[]
      | undefined;

    if (typeof rest[0] === "string") {
      statusMessage = rest[0];
      headersArg = rest[1] as
        | http.OutgoingHttpHeaders
        | readonly string[]
        | undefined;
    } else {
      headersArg = rest[0] as
        | http.OutgoingHttpHeaders
        | readonly string[]
        | undefined;
    }

    if (Array.isArray(headersArg)) {
      const updated = rewriteHeaderArray(headersArg, statusCode, existing);
      if (updated) {
        if (existing !== undefined) this.removeHeader("cache-control");
        return statusMessage !== undefined
          ? originalWriteHead.call(this, statusCode, statusMessage, updated)
          : originalWriteHead.call(this, statusCode, updated);
      }
    } else if (headersArg && typeof headersArg === "object") {
      const updated = rewriteHeaderObject(
        headersArg as http.OutgoingHttpHeaders,
        statusCode,
        existing,
      );
      if (updated) {
        if (existing !== undefined) this.removeHeader("cache-control");
        return statusMessage !== undefined
          ? originalWriteHead.call(this, statusCode, statusMessage, updated)
          : originalWriteHead.call(this, statusCode, updated);
      }
    } else {
      const replacement = sanitizeCacheControlHeader(statusCode, existing);
      if (replacement) this.setHeader("Cache-Control", replacement);
    }

    return originalWriteHead.call(this, statusCode, ...rest);
  } as typeof http.ServerResponse.prototype.writeHead;
}
