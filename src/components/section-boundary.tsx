"use client";

import { Component, type ReactNode } from "react";

/**
 * Keeps a server error to its part of the page: the browser renders
 * `fallback` there and the rest as usual. In a document, an error outside
 * any Suspense still answers 500, so nothing stores the page as good.
 */
export class SectionBoundary extends Component<
  { children: ReactNode; fallback: (reset: () => void) => ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  reset = () => this.setState({ failed: false });

  render() {
    return this.state.failed
      ? this.props.fallback(this.reset)
      : this.props.children;
  }
}
