import { useEffect, useState } from "react";

type Listener = (intersecting: boolean) => void;

interface SharedObserver {
  observer: IntersectionObserver;
  listeners: Map<Element, Set<Listener>>;
}

// One IntersectionObserver per root margin, shared by every element that uses it: a rail or
// storyboard with hundreds of thumbnails would otherwise create hundreds of observers.
const sharedObservers = new Map<string, SharedObserver>();

function observeElement(element: Element, rootMargin: string, listener: Listener): () => void {
  let shared = sharedObservers.get(rootMargin);
  if (!shared) {
    const listeners = new Map<Element, Set<Listener>>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          listeners.get(entry.target)?.forEach((notify) => notify(entry.isIntersecting));
        }
      },
      { rootMargin },
    );
    shared = { observer, listeners };
    sharedObservers.set(rootMargin, shared);
  }
  const { observer, listeners } = shared;
  let forElement = listeners.get(element);
  if (!forElement) {
    forElement = new Set();
    listeners.set(element, forElement);
    observer.observe(element);
  }
  forElement.add(listener);
  return () => {
    const current = listeners.get(element);
    if (!current) return;
    current.delete(listener);
    if (current.size > 0) return;
    listeners.delete(element);
    observer.unobserve(element);
    if (listeners.size === 0) {
      observer.disconnect();
      sharedObservers.delete(rootMargin);
    }
  };
}

export interface UseInViewOptions {
  /**
   * `true` (default): once the element has been near the viewport the result stays true.
   * `false`: the result follows the element, so it turns false again when it scrolls away by
   * more than `rootMargin`, letting callers cancel pending work or release memory.
   */
  once?: boolean;
}

/**
 * Whether an element is near the viewport. Used to defer media downloads until an item is
 * about to be shown and, with `once: false`, to notice when it has left again. Environments
 * without IntersectionObserver report the element as visible immediately.
 */
export function useInView<T extends Element>(
  element: T | null,
  rootMargin = "200px",
  options: UseInViewOptions = {},
): boolean {
  const { once = true } = options;
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    let stop = () => {};
    stop = observeElement(element, rootMargin, (intersecting) => {
      if (intersecting) {
        setInView(true);
        if (once) stop();
      } else if (!once) {
        setInView(false);
      }
    });
    return () => stop();
  }, [element, rootMargin, once]);
  return inView;
}
