"use client";

import {
  createElement,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";

/** A component whose code loads after the page: `fallback` stands in for it
 *  until then, and stays if the code can't load. */
export function LazyComponent<P extends object>({
  load,
  props,
  fallback,
}: {
  load: () => Promise<ComponentType<P>>;
  props: P;
  fallback: ReactNode;
}) {
  const [component, setComponent] = useState<ComponentType<P> | null>(null);
  useEffect(() => {
    let active = true;
    load().then(
      (loaded) => {
        if (active) setComponent(() => loaded);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [load]);
  return component ? createElement(component, props) : <>{fallback}</>;
}
