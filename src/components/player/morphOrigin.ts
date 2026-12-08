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
 * The mini player catches the closing player from above: the sheet hands over
 * the exact height it dropped from, so the bar can start there without a frame
 * of it sitting in the wrong place.
 */
let pendingDrop = 0;

export function setPendingMiniDrop(px: number) {
  pendingDrop = px;
}

export function takePendingMiniDrop(): number {
  const value = pendingDrop;
  pendingDrop = 0;
  return value;
}
