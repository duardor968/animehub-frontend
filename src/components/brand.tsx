import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import lockup1x from "@/assets/brand/animehub-lockup-148.webp";
import lockup2x from "@/assets/brand/animehub-lockup-296.webp";
import { LinkProgress } from "./link-progress";

// Static imports get content-hashed URLs under /_next/static/media, which
// Next serves with an immutable one-year cache.
const assetUrl = (asset: StaticImageData | string) =>
  typeof asset === "string" ? asset : asset.src;

/** The AnimeHub lockup (mark + wordmark), 148 CSS px wide. */
export function BrandLockup({
  className = "",
  decorative = false,
}: {
  className?: string;
  decorative?: boolean;
}) {
  return (
    <picture className="flex shrink-0">
      <source
        srcSet={`${assetUrl(lockup1x)} 1x, ${assetUrl(lockup2x)} 2x`}
        type="image/webp"
      />
      <Image
        src={lockup2x}
        width={148}
        height={34}
        alt={decorative ? "" : "AnimeHub"}
        loading={decorative ? "lazy" : "eager"}
        className={`h-auto w-37 max-w-full object-contain object-left ${className}`}
      />
    </picture>
  );
}

export function Brand() {
  return (
    <Link
      className="flex h-11 w-37 shrink-0 items-center rounded-md outline-none focus-visible:status-focused max-sm:w-33"
      href="/"
      aria-label="AnimeHub, inicio"
    >
      <BrandLockup />
      <LinkProgress />
    </Link>
  );
}
