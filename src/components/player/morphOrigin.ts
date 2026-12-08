/**
 * One-shot hand-off of geometry from the mini player to the expanded sheet.
 *
 * The mini bar is still mounted (and covered) when the sheet appears, so the
 * rects are captured on tap and read once during the sheet's first layout pass.
 * Every landmark the sheet animates is recorded here: the surface grows out of
 * `bar`, the cover out of `art`, the title block out of `text` and the play
 * button out of `play`.
 */
export interface MorphOrigin {
  /** Whole mini-player bar — the surface the sheet grows out of. */
  bar: DOMRect;
  /** The mini-player thumbnail — the cover grows out of it. */
  art: DOMRect;
  /** Title + artist block. */
  text: DOMRect | null;
  /** Play / pause button. */
  play: DOMRect | null;
}

let pending: MorphOrigin | null = null;

/** Read the bar's landmarks without consuming anything. */
export function readMorphOrigin(bar: Element | null, art: Element | null): MorphOrigin | null {
  if (!bar || !art) return null;
  const query = (selector: string) => bar.querySelector(selector)?.getBoundingClientRect() ?? null;
  return {
    bar: bar.getBoundingClientRect(),
    art: art.getBoundingClientRect(),
    text: query('[data-morph="text"]'),
    play: query('[data-morph="play"]'),
  };
}

export function captureMorphOrigin(bar: Element | null, art: Element | null) {
  pending = readMorphOrigin(bar, art);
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
