import React, { useEffect, useRef, useState } from "react";

interface LazyViewportProps {
  children: React.ReactNode;
  placeholder: React.ReactNode;
  rootMargin?: string;
}

/**
 * Defers mounting below-the-fold sections (and any data fetches/images inside)
 * until the placeholder scrolls near the viewport.
 */
export function LazyViewport({
  children,
  placeholder,
  rootMargin = "200px",
}: LazyViewportProps) {
  const [visible, setVisible] = useState(
    () => typeof window !== "undefined" && !("IntersectionObserver" in window)
  );
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (visible) return;
    const node = sentinelRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible, rootMargin]);

  return <div ref={sentinelRef}>{visible ? children : placeholder}</div>;
}
