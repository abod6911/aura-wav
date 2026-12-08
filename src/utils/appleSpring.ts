/**
 * Apple fluid-UI spring parameters.
 *
 * Every spring is authored the way Apple authors them — a perceptual duration T
 * (seconds) and a damping ratio — and only then converted to the damped harmonic
 * oscillator constants our animation layer integrates (mass = 1):
 *
 *   k = (2π / T)²          c = 4π · ζ / T
 *   a = −k · (x − x_target) − c · v
 *
 * ζ = 1 never overshoots (sheets, navigation), ζ ≈ 0.85 is snappy, ζ ≈ 0.7 is
 * bouncy (Dynamic Island, playful elements).
 */
export interface AppleSpringSpec {
  /** Perceptual duration in seconds. */
  T: number;
  /** Damping ratio — 1 is critically damped, below 1 overshoots. */
  dampingRatio: number;
}

/** Damping ratio implied by Apple's "bounce" knob. */
export function bounceToDamping(bounce: number): number {
  return bounce >= 0 ? 1 - bounce : 1 / (1 + bounce);
}

export function springPhysics({ T, dampingRatio }: AppleSpringSpec) {
  const omega = (2 * Math.PI) / T;
  return {
    stiffness: omega * omega,
    damping: (4 * Math.PI * dampingRatio) / T,
  };
}

/** A framer-motion transition carrying the same physics. */
export function appleSpring(spec: AppleSpringSpec) {
  return {
    type: 'spring' as const,
    mass: 1,
    ...springPhysics(spec),
  };
}

/** Presets, all compressed onto the player's 300ms open. */
export const APPLE_SMOOTH: AppleSpringSpec = { T: 0.3, dampingRatio: 1 };
export const APPLE_BOUNCY: AppleSpringSpec = { T: 0.3, dampingRatio: 0.7 };
