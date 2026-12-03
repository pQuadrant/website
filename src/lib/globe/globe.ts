/**
 * The globe motif: a self-contained module that draws a point-cloud Earth onto
 * a canvas it is handed.
 *
 * It contains no React, imports nothing from `src/components/`, holds no colour
 * value, and reads nothing from the DOM other than the canvas itself, the
 * visitor's motion preference, the corner regions `chromeClearance`
 * measures for the radius, and the page being shown again
 * (`surface-loss.ts`). Everything else arrives through the handle
 * returned by `createGlobe`. See Engine modules in `codebase-map/globe.md`.
 *
 * This file owns the lifecycle only: the frame clock, the motion preference,
 * and shutdown. What the values are is `state.ts`, where they land on screen is
 * `projection.ts`, and how they are painted is `draw.ts`.
 */

import {
  type GlobeColours,
  type PaintColours,
  paint,
  resolveColours,
} from "@/lib/globe/draw";
import {
  ENTRANCE,
  type GlobeEntranceField,
  createEntranceField,
} from "@/lib/globe/entrance";
import { createGlobePointSet } from "@/lib/globe/point-set";
import {
  type GlobeView,
  createGlobeFrame,
  motifRadius,
  project,
} from "@/lib/globe/projection";
import { advance, createGlobeState, snap } from "@/lib/globe/state";
import { onSurfaceMaybeLost } from "@/lib/canvas/surface-loss";
import { chromeClearance } from "@/lib/stage/chrome-clearance";

/**
 * Ceiling on the canvas backing store, as a multiple of the layout size.
 *
 * A full 3x buffer for a field of one-pixel squares costs a great deal and
 * shows nothing at these point sizes.
 */
const MAX_PIXEL_RATIO = 1.5;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

export interface GlobeOptions {
  /** Point colours, read from the design tokens by whoever mounts the globe. */
  colours: GlobeColours;
  /**
   * The stage's vertical centre, in CSS pixels, given the canvas height.
   *
   * A function rather than a number because it is re-read on every resize, and
   * it arrives from outside rather than being computed here for the same reason
   * the colours do: the answer lives in CSS, and this module reads no CSS custom
   * property itself. It is not `height / 2` — see Stage centre in
   * `codebase-map/stage.md`.
   */
  centreY: (stageHeight: number) => number;
}

export interface GlobeHandle {
  /** Recompute dimensions and backing store. Geometry is not rebuilt. */
  resize(): void;
  /** Cancel the loop and release everything. Safe to call more than once. */
  destroy(): void;
}

/** Narrows the context once, so the draw path is not littered with null checks. */
function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("globe: canvas 2d context unavailable");
  }
  return context;
}

export function createGlobe(
  canvas: HTMLCanvasElement,
  options: GlobeOptions,
): GlobeHandle {
  const context = context2d(canvas);

  // Allocated once, for the lifetime of the globe.
  const points = createGlobePointSet();
  const state = createGlobeState();
  const frame = createGlobeFrame();
  const colours: PaintColours = resolveColours(context, options.colours);
  const view: GlobeView = {
    width: 0,
    height: 0,
    centreX: 0,
    centreY: 0,
    radius: 0,
  };

  const reducedMotion = window.matchMedia(REDUCED_MOTION);

  /**
   * The entrance, or nothing at all.
   *
   * Under reduced motion there is no sequence: no field is drawn and the globe
   * paints its settled frame directly. The second condition covers a page that
   * took longer to reach this line than the sequence takes to run — a slow
   * hydration, or a development fast refresh — where the honest answer is that
   * the entrance has already been and gone.
   */
  const entrance: GlobeEntranceField | null =
    !reducedMotion.matches && performance.now() < ENTRANCE.endMs
      ? createEntranceField(points.count)
      : null;

  let animationFrame = 0;
  let ratio = 1;
  let running = false;
  let lastFrameTime = 0;
  let destroyed = false;

  function measure(): void {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);

    view.width = width;
    view.height = height;
    view.centreX = width / 2;
    // Not `height / 2`: the canvas is the large viewport and the visitor sees
    // less than that. The density falloff and the ambient light centre on this
    // same number.
    view.centreY = options.centreY(height);

    // And not `height` either, for the same reason the line above is not
    // `height / 2`. The radius used to read the canvas height while the centre
    // read the visible one, so the globe was sized for one viewport and centred
    // in a shorter one and overhung by half the difference at each end. Twice
    // the centre is the visible height, which is the one number both of these
    // now come from.
    //
    // The chrome term is measured here rather than per frame: the corner
    // regions are laid out from the first frame and only their opacity
    // animates, so this is a layout read on resize and not on every tick.
    const visibleHeight = view.centreY * 2;
    view.radius = motifRadius(
      width,
      visibleHeight,
      chromeClearance(view.centreX, view.centreY),
    );

    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }

  function render(): void {
    // Draw in CSS pixels; the backing store scale is the context's problem.
    // Set on every frame, not once per resize: the browser may reset a
    // canvas's state without resizing it (see `surface-loss.ts`), and a
    // reset transform draws the globe at 1/ratio of its size in the top-left
    // corner until something sets it again.
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    project(points, entrance, state, view, frame);
    paint(context, frame, colours, view, state);
  }

  function loop(time: number): void {
    animationFrame = requestAnimationFrame(loop);

    // The first frame has nothing to measure against, so it advances nothing.
    const delta = lastFrameTime === 0 ? 0 : (time - lastFrameTime) / 1000;
    lastFrameTime = time;

    // `time` is milliseconds since the page's time origin, which is the clock
    // the entrance is written against and the same one the starfield's and the
    // chrome's CSS fades run on. Passed through rather than accumulated: three
    // layers on one timeline, with nothing handing a start time around.
    advance(state, delta, time);
    render();
  }

  function startLoop(): void {
    if (running || destroyed) return;
    running = true;
    lastFrameTime = 0;
    animationFrame = requestAnimationFrame(loop);
  }

  function stopLoop(): void {
    if (!running) return;
    running = false;
    cancelAnimationFrame(animationFrame);
  }

  /**
   * Switches between the running loop and a single static frame.
   *
   * Re-read on every change rather than once at start-up, so turning the
   * preference on or off while the page is open takes effect without a reload.
   */
  function applyMotionPreference(): void {
    if (reducedMotion.matches) {
      stopLoop();
      snap(state);
      render();
    } else {
      startLoop();
    }
  }

  reducedMotion.addEventListener("change", applyMotionPreference);

  function resize(): void {
    if (destroyed) return;
    measure();
    // The loop repaints on its own; the static frame has to be asked.
    if (!running) render();
  }

  // The running loop recovers on its next frame by itself; the static frame
  // under reduced motion is painted once and needs telling.
  const stopWatchingSurface = onSurfaceMaybeLost([canvas], resize);

  measure();
  applyMotionPreference();

  return {
    resize,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopLoop();
      stopWatchingSurface();
      reducedMotion.removeEventListener("change", applyMotionPreference);
    },
  };
}
