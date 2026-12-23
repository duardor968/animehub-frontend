import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // Cap stale-while-revalidate on ISR pages (default is 1 year).
  expireTime: 300,
  // Emit metadata inside <head> for every user agent (browsers, Googlebot,
  // Lighthouse), not only social crawlers.
  htmlLimitedBots: /.*/,
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1"],
  images: { unoptimized: true },
  experimental: {
    optimizePackageImports: ["@heroui/react"],
  },
  async headers() {
    const api =
      process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";
    const apiOrigin = new URL(api).origin;
    // Our WebP copies of the artwork (the API falls back to the source CDN
    // for images it has not converted yet).
    const media = process.env.NEXT_PUBLIC_MEDIA_URL;
    const mediaSource = media ? ` ${new URL(media).origin}` : "";
    const developmentScripts =
      process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'";
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              `img-src 'self' data: https://cdn.animeav1.com${mediaSource}`,
              "style-src 'self' 'unsafe-inline'",
              `script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com${developmentScripts}`,
              `connect-src 'self' ${apiOrigin} https://api.jdownloader.org http://127.0.0.1:9666`,
              "form-action 'self' http://127.0.0.1:9666",
              "frame-src 'self' http://127.0.0.1:9666",
              "object-src 'none'",
              "base-uri 'self'",
              "frame-ancestors 'none'",
            ].join("; "),
          },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
      {
        // Shared-cacheable HTML on 200; src/instrumentation.ts strips these
        // headers to no-store on any 4xx/5xx or temporary redirect response.
        source: "/",
        headers: [
          {
            key: "Cache-Control",
            value:
              "public, max-age=0, s-maxage=60, stale-while-revalidate=240",
          },
        ],
      },
      {
        source: "/catalogo",
        headers: [
          {
            key: "Cache-Control",
            value:
              "public, max-age=0, s-maxage=120, stale-while-revalidate=300",
          },
        ],
      },
      {
        source: "/anime/:slug",
        headers: [
          {
            key: "Cache-Control",
            value:
              "public, max-age=0, s-maxage=60, stale-while-revalidate=120",
          },
        ],
      },
      {
        // Personalized by viewer timezone (/horario) or per-query (/buscar):
        // never shared-cached, but omit no-store so browser bf-cache works.
        source: "/(horario|buscar)",
        headers: [
          {
            key: "Cache-Control",
            value: "private, no-cache",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
