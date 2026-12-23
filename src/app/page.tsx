import type { Metadata } from "next";
import { connection } from "next/server";
import { HomeBoundary, HomeView } from "@/components/home/home-view";
import { fetchHome } from "@/lib/api/home";
import { siteDescription, siteOpenGraph, siteTitle } from "@/lib/site";

export const revalidate = 60;

export const metadata: Metadata = {
  title: { absolute: siteTitle },
  alternates: { canonical: "/" },
  openGraph: {
    ...siteOpenGraph,
    title: siteTitle,
    description: siteDescription,
    url: "/",
  },
};

// The home content is part of the first HTML response (no Suspense fallback
// streamed ahead of it), so it shows without JavaScript and to link-preview
// bots.
export default function HomePage() {
  return (
    <HomeBoundary>
      <Home />
    </HomeBoundary>
  );
}

// Never bake an empty placeholder into ISR: during `next build` without a
// reachable API, opt out of prerendering via connection(); at runtime, rethrow
// so Next keeps the previous good snapshot. Once that expires it answers 500
// and HomeBoundary asks for the home from the browser.
async function Home() {
  let home;
  try {
    home = await fetchHome();
  } catch (error) {
    if (process.env.NEXT_PHASE === "phase-production-build") {
      await connection();
      return <HomeView initialHome={null} />;
    }
    throw error;
  }
  return <HomeView initialHome={home} />;
}
