"use client";

import {
  Component,
  createElement,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";

interface BoundaryProps {
  children: ReactNode;
  /** Changing this value clears a caught error so the child can retry. */
  resetKey?: number | string;
  /** Rendered instead of the crashed child (defaults to null). */
  fallback?: ReactNode | ((retry: () => void) => ReactNode);
  /** Called when a chunk load or render error is caught. */
  onError?: (error: Error, retry: () => void) => void;
}

interface BoundaryState {
  error: Error | null;
  attempt: number;
}

/**
 * Isolates lazy overlay/chunk failures (`ChunkLoadError`) so a transient
 * network failure never escalates to the route-level `error.tsx`.
 */
export class LazyOverlayBoundary extends Component<
  BoundaryProps,
  BoundaryState
> {
  state: BoundaryState = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error) {
    this.props.onError?.(error, this.retry);
  }

  componentDidUpdate(prevProps: BoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState((current) => ({
        error: null,
        attempt: current.attempt + 1,
      }));
    }
  }

  retry = () => {
    this.setState((current) => ({
      error: null,
      attempt: current.attempt + 1,
    }));
  };

  render() {
    if (this.state.error) {
      const { fallback } = this.props;
      return typeof fallback === "function"
        ? fallback(this.retry)
        : (fallback ?? null);
    }
    return this.props.children;
  }
}

type Loader<P extends object> = () => Promise<ComponentType<P>>;

/**
 * Loads a client-only component on demand, showing `fallback` while loading
 * (and on SSR) and throwing chunk failures to the surrounding
 * `LazyOverlayBoundary`. Incrementing `attempt` re-runs `load()` fresh.
 */
export function RetryableLazy<P extends object>({
  load,
  attempt,
  fallback = null,
  componentProps,
}: {
  load: Loader<P>;
  attempt: number;
  fallback?: ReactNode;
  componentProps: P;
}) {
  const [state, setState] = useState<{
    attempt: number;
    component: ComponentType<P> | null;
    error: unknown;
  }>({ attempt: -1, component: null, error: null });

  useEffect(() => {
    let cancelled = false;
    load().then(
      (component) => {
        if (!cancelled) setState({ attempt, component, error: null });
      },
      (error: unknown) => {
        if (!cancelled) setState({ attempt, component: null, error });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, attempt]);

  if (state.attempt === attempt && state.error) throw state.error;
  if (state.attempt !== attempt || !state.component) return <>{fallback}</>;
  return createElement(state.component, componentProps);
}
