/**
 * One-shot hand-off of geometry from the mini player to the expanded sheet.
 *
 * The mini bar is unmounted-ish (covered) the moment the sheet mounts, so the
 * rects are captured on tap and read once during the sheet's first layout pass.
 */
export interface MorphOrigin {
  /** Whole mini-player bar. */
  bar: DOMRect;
  /** The mini-player thumbnail — the cover grows out of it. */
  art: DOMRect;
}

let pending: MorphOrigin | null = null;

export function captureMorphOrigin(bar: Element | null, art: Element | null) {
  if (!bar || !art) return;
  pending = { bar: bar.getBoundingClientRect(), art: art.getBoundingClientRect() };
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
