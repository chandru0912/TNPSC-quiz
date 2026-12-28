/**
 * TNPSC Aspirant Orbit - Shared Scroll Lock Utility
 * Reference-counted background scroll locking for drawers,
 * menus and modals.
 *
 * NOTE (2026-12-28 mobile blink fix): this used to lock the
 * page with `body { position: fixed; top: -scrollY }` and
 * restore + window.scrollTo() on unlock. Toggling fixed
 * positioning forces the browser to repaint the whole page
 * (fixed navbar, glass cards, everything), which showed on
 * mobile as a visible blink every time the 3-line menu /
 * sidebar opened and closed. Overflow locking achieves the
 * same result without moving the page: no repaint, no
 * scroll-position restore, no blink. Internal scroll areas
 * (drawer list, modal bodies) keep scrolling via their own
 * overflow + overscroll-behavior: contain.
 */

interface SavedStyles {
  bodyOverflow: string;
  bodyOverscrollBehavior: string;
  bodyPaddingRight: string;
  htmlOverflow: string;
  htmlOverscrollBehavior: string;
}

let activeLockCount = 0;
let savedStyles: SavedStyles | null = null;

/**
 * Locks background page scrolling. Reference counted so
 * multiple open overlays do not conflict.
 */
export function lockScroll(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  if (activeLockCount === 0) {
    const body = document.body;
    const html = document.documentElement;

    // Scrollbar width, so hiding it does not shift layout
    // sideways on desktop.
    const scrollbarWidth = window.innerWidth - html.clientWidth;

    savedStyles = {
      bodyOverflow: body.style.overflow,
      bodyOverscrollBehavior: body.style.overscrollBehavior,
      bodyPaddingRight: body.style.paddingRight,
      htmlOverflow: html.style.overflow,
      htmlOverscrollBehavior: html.style.overscrollBehavior,
    };

    html.style.overflow = 'hidden';
    html.style.overscrollBehavior = 'none';
    body.style.overflow = 'hidden';
    body.style.overscrollBehavior = 'none';

    if (scrollbarWidth > 0) {
      body.style.paddingRight = `${scrollbarWidth}px`;
    }
  }

  activeLockCount++;
}

/**
 * Decrements the lock count and restores background
 * scrolling when the last overlay closes. The page never
 * moved, so there is no scroll position to restore.
 */
export function unlockScroll(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  if (activeLockCount <= 0) {
    activeLockCount = 0;
    return;
  }

  activeLockCount--;

  if (activeLockCount === 0 && savedStyles) {
    const body = document.body;
    const html = document.documentElement;
    const styles = savedStyles;

    body.style.overflow = styles.bodyOverflow;
    body.style.overscrollBehavior = styles.bodyOverscrollBehavior;
    body.style.paddingRight = styles.bodyPaddingRight;
    html.style.overflow = styles.htmlOverflow;
    html.style.overscrollBehavior = styles.htmlOverscrollBehavior;

    savedStyles = null;
  }
}

/**
 * Helper to inspect lock state for debugging and tests
 */
export function getActiveLockCount(): number {
  return activeLockCount;
}
