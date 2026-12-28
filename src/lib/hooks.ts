import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router";

/** Width of an element, kept current as it resizes. */
export function useWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect();
    if (!node) return;
    observer.current = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    observer.current.observe(node);
  }, []);
  return [ref, width];
}

function useMedia(query: string) {
  return useSyncExternalStore(
    (notify) => {
      const media = matchMedia(query);
      media.addEventListener("change", notify);
      return () => media.removeEventListener("change", notify);
    },
    () => matchMedia(query).matches,
  );
}
export const useReducedMotion = () => useMedia("(prefers-reduced-motion: reduce)");
export const useCompact = () => useMedia("(max-width: 767px)");

/** True once the element has been on screen. */
export function useSeen<T extends Element>(margin = "0px 0px -15% 0px"): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    const observer = new IntersectionObserver(([entry]) => entry!.isIntersecting && setSeen(true), { rootMargin: margin });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [seen, margin]);
  return [ref, seen];
}

/** The product drawer lives in the address bar, so any product view can be linked. */
export function useProductDrawer() {
  const [params, setParams] = useSearchParams();
  const sku = params.get("product");
  const open = useCallback(
    (next: string | null) =>
      setParams((current) => {
        const updated = new URLSearchParams(current);
        if (next) updated.set("product", next);
        else updated.delete("product");
        return updated;
      }, { preventScrollReset: true }),
    [setParams],
  );
  return { sku, open };
}

/** A value that settles after the user stops changing it. */
export function useDebounced<T>(value: T, delay = 220): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

export type Theme = "dark" | "light" | "system";
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("theme") as Theme | null) ?? "dark");
  const light = useMedia("(prefers-color-scheme: light)");
  useEffect(() => {
    localStorage.setItem("theme", theme);
    document.documentElement.dataset.theme = theme === "system" ? (light ? "light" : "dark") : theme;
  }, [theme, light]);
  return [theme, setTheme];
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} | Stock-out Predictor`;
  }, [title]);
}
