/**
 * When a canvas may have lost what was drawn on it.
 *
 * A browser may throw away a canvas's pixels and its drawing state (transform,
 * fill, alpha) without the canvas changing size, so no resize event follows.
 * iOS Safari does this to tabs left in the background for a while, to free
 * memory: the page comes back with the canvas blank, or with its scale reset so
 * everything is drawn at a fraction of its size in the top-left corner. A
 * browser is allowed to do this; no canvas on this site may assume its pixels
 * or its state outlive the moment they were drawn.
 *
 * Nothing reliably announces the loss everywhere. `contextrestored` exists in
 * some browsers only, so this also treats the page being shown again (the tab
 * returning to view, or the page coming back from the back/forward cache) as
 * a possible loss. Repainting then is cheap and always correct.
 *
 * See Canvas state in `docs/conventions.md`.
 */

/**
 * Calls `repaint` whenever the canvases may have lost their pixels or state.
 * Returns the function that stops listening.
 */
export function onSurfaceMaybeLost(
  canvases: readonly HTMLCanvasElement[],
  repaint: () => void,
): () => void {
  const onVisibility = () => {
    if (document.visibilityState === "visible") repaint();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) repaint();
  };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  for (const canvas of canvases) {
    canvas.addEventListener("contextrestored", repaint);
  }

  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pageshow", onPageShow);
    for (const canvas of canvases) {
      canvas.removeEventListener("contextrestored", repaint);
    }
  };
}
