/**
 * One-shot hand-off of geometry from the mini player to the expanded sheet.
 *
 * The mini bar is still mounted (and covered) when the sheet appears, so the
 * rects are captured on tap and read once during the sheet's first layout pass.
 * Every landmark the sheet animates is recorded here: the surface grows out of
 * `bar`, the cover out of `art`, the title block out of `text` and the play
 * button out of `play`.
 */
export interface MorphRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface MorphOrigin {
  /** Whole mini-player bar — the surface the sheet grows out of. */
  bar: MorphRect;
  /** The mini-player thumbnail — the cover grows out of it. */
  art: MorphRect;
  /** Title + artist block. */
  text: MorphRect | null;
  /** Play / pause button. */
  play: MorphRect | null;
}

const shift = (r: DOMRect, offsetY: number): MorphRect => ({
  left: r.left,
  top: r.top - offsetY,
  right: r.right,
  bottom: r.bottom - offsetY,
  width: r.width,
  height: r.height,
});

let pending: MorphOrigin | null = null;

/**
 * Read the bar's landmarks without consuming anything. `offsetY` is the bar's
 * current transform, so a bar that is still falling can still report the rect it
 * will come to rest at — the sheet has to grow out of that one.
 */
export function readMorphOrigin(bar: Element | null, art: Element | null, offsetY = 0): MorphOrigin | null {
  if (!bar || !art) return null;
  const query = (selector: string) => {
    const el = bar.querySelector(selector);
    return el ? shift(el.getBoundingClientRect(), offsetY) : null;
  };
  return {
    bar: shift(bar.getBoundingClientRect(), offsetY),
    art: shift(art.getBoundingClientRect(), offsetY),
    text: query('[data-morph="text"]'),
    play: query('[data-morph="play"]'),
  };
}

export function captureMorphOrigin(bar: Element | null, art: Element | null, offsetY = 0) {
  pending = readMorphOrigin(bar, art, offsetY);
}

export function takeMorphOrigin(): MorphOrigin | null {
  const value = pending;
  pending = null;
  return value;
}

/** Read without consuming — lets the sheet compute its first paint. */
export function peekMorphOrigin(): MorphOrigin | null {
  return pending;
}

/**
 * What the closing sheet hands to the mini player: how far above the dock the
 * bar should start, and where the cover and the title are on screen right now.
 * The bar renders its own copies of them at those rects and lets them chase it
 * down, so they ride the fall instead of having to be re-aimed every frame.
 */
export interface MiniCatch {
  drop: number;
  /** How hard the sheet was flicked, in px/s — the bar inherits it. */
  dropVelocity?: number;
  art: { left: number; top: number; width: number; height: number };
  text: { left: number; top: number; width: number; height: number };
}

let pendingCatch: MiniCatch | null = null;

export function setPendingCatch(payload: MiniCatch) {
  pendingCatch = payload;
}

export function takePendingCatch(): MiniCatch | null {
  const value = pendingCatch;
  pendingCatch = null;
  return value;
}
