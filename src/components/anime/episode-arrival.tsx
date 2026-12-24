"use client";

import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

// The link to an episode being followed. Only following one sets it: Back,
// Forward and a reload keep the place the browser restores.
let followedHref: string | null = null;

/** For the `onNavigate` of a link to an episode. */
export function followEpisodeLink(href: string) {
  followedHref = href;
}

/** Whether the page still has to go to the episode its link named. */
const PendingArrival = createContext<RefObject<boolean> | null>(null);

/**
 * Around an anime's page that loads behind its skeleton. Next looks for the
 * link's episode as the skeleton shows and gives up, leaving the page where
 * the previous one was scrolled to. The skeleton shows from the top instead,
 * and the episodes go to theirs as they show (useEpisodeArrival).
 */
export function EpisodeArrival({ children }: { children: ReactNode }) {
  const pendingRef = useRef(false);
  useLayoutEffect(() => {
    const href = followedHref;
    followedHref = null;
    const { pathname, search, hash } = window.location;
    if (href !== `${pathname}${search}${hash}`) return;
    pendingRef.current = true;
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);
  return <PendingArrival value={pendingRef}>{children}</PendingArrival>;
}

/** Goes to the followed episode before the episodes are first painted, unless
 *  the reader scrolled while they loaded. */
export function useEpisodeArrival() {
  const pendingRef = use(PendingArrival);
  useLayoutEffect(() => {
    if (!pendingRef?.current) return;
    pendingRef.current = false;
    if (window.scrollY === 0)
      document
        .getElementById(window.location.hash.slice(1))
        ?.scrollIntoView({ behavior: "instant" });
  }, [pendingRef]);
}
