import { Transition, Variants } from 'framer-motion';

/**
 * AuraWave Calibrated 60-120fps Apple/Spotify Motion System
 * - Hardware-accelerated GPU transitions (transform & opacity only)
 * - Calm, weighted deceleration on mobile (never hyper-fast or twitchy)
 * - Zero opacity: 0 stagger traps on main views so pages can NEVER render blank
 */

// ── Timing & Easing Curves ──
export const APPLE_EASE_SHEET = [0.32, 0.72, 0, 1] as const;
export const APPLE_EASE_MICRO = [0.22, 1, 0.36, 1] as const;
export const APPLE_EASE_ARTWORK = [0.22, 1, 0.36, 1] as const;

// ── Unified Calm Spring Physics ──
export const APPLE_SPRING_SHEET: Transition = {
  type: 'spring',
  stiffness: 320,
  damping: 34,
  mass: 0.95,
};

export const APPLE_SPRING_FAST: Transition = {
  type: 'spring',
  stiffness: 360,
  damping: 32,
  mass: 0.85,
};

export const APPLE_SPRING_BOUNCE: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 28,
  mass: 0.85,
};

// ── Modal & Bottom Sheet Variants ──
export const BACKDROP_VARIANTS: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { duration: 0.24, ease: APPLE_EASE_MICRO },
  },
  exit: {
    opacity: 0,
    transition: { duration: 0.2, ease: APPLE_EASE_MICRO },
  },
};

export const BOTTOM_SHEET_VARIANTS: Variants = {
  hidden: { y: '100%' },
  visible: {
    y: 0,
    transition: { duration: 0.32, ease: APPLE_EASE_SHEET },
  },
  exit: {
    y: '100%',
    transition: { duration: 0.26, ease: APPLE_EASE_SHEET },
  },
};

export const DIALOG_VARIANTS: Variants = {
  hidden: { opacity: 0, scale: 0.97, y: 12 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { duration: 0.28, ease: APPLE_EASE_SHEET },
  },
  exit: {
    opacity: 0,
    scale: 0.97,
    y: 10,
    transition: { duration: 0.2, ease: APPLE_EASE_MICRO },
  },
};

// ── Tab / Page Transitions (Never starts invisible at 0) ──
export const TAB_TRANSITION_VARIANTS: Variants = {
  initial: { opacity: 0.94, y: 6 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.22, ease: APPLE_EASE_MICRO },
  },
  exit: {
    opacity: 0.94,
    transition: { duration: 0.12, ease: APPLE_EASE_MICRO },
  },
};

// ── Expanded Player Artwork Transition ──
export const ARTWORK_SCALE_TRANSITION: Transition = {
  duration: 0.34,
  ease: APPLE_EASE_ARTWORK,
};

// ── Shared Smooth Springs for Pills, Indicators & Tactile Presses ──
export const LUXURY_SPRING: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 26,
  mass: 0.78,
};

export const SPRING_GLIDE: Transition = {
  type: 'spring',
  stiffness: 400,
  damping: 30,
  mass: 0.8,
};

// ── Safe Container & Item Variants (Never hides pages at opacity: 0) ──
export const STAGGER_CONTAINER: Variants = {
  initial: { opacity: 1 },
  hidden: { opacity: 1 },
  animate: {
    opacity: 1,
    transition: {
      staggerChildren: 0.03,
    },
  },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.03,
    },
  },
};

export const STAGGER_ITEM: Variants = {
  initial: { opacity: 0.95, y: 6 },
  hidden: { opacity: 0.95, y: 6 },
  animate: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.24,
      ease: APPLE_EASE_MICRO,
    },
  },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.24,
      ease: APPLE_EASE_MICRO,
    },
  },
};

export const CARD_TAP_ANIMATION = {
  whileHover: { y: -2, transition: { duration: 0.2, ease: APPLE_EASE_MICRO } },
  whileTap: { scale: 0.975, transition: { duration: 0.14 } },
};

// ── Play/Pause & Icon Morph Spring (Calm, zero jitter) ──
export const PLAY_ICON_SPRING: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 30,
  mass: 0.75,
};

// ── Editorial Hero Artwork / Header Entrance ──
export const VIEW_HERO_VARIANTS: Variants = {
  initial: { opacity: 0.9, scale: 0.97, y: 8 },
  animate: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { duration: 0.32, ease: APPLE_EASE_ARTWORK },
  },
};

// ── Artwork Crossfade on Track Switch ──
export const ARTWORK_CROSSFADE_TRANSITION: Transition = {
  duration: 0.24,
  ease: APPLE_EASE_ARTWORK,
};

// ── Pop-In Badge / Toast / Floating Pill ──
export const POP_IN_VARIANTS: Variants = {
  hidden: { opacity: 0, scale: 0.94, y: -8 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { duration: 0.24, ease: APPLE_EASE_MICRO },
  },
  exit: {
    opacity: 0,
    scale: 0.95,
    y: -6,
    transition: { duration: 0.18, ease: APPLE_EASE_MICRO },
  },
};

// ── iOS 26 Liquid Glass Tactile Physics ──
export const LIQUID_GLASS_SPRING: Transition = {
  type: 'spring',
  stiffness: 430,
  damping: 30,
  mass: 0.78,
};

export const LIQUID_TAB_SPRING: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 34,
  mass: 0.82,
};

export const LIQUID_PRESS_TAP = {
  scale: 0.91,
  transition: { duration: 0.09, ease: APPLE_EASE_MICRO },
};
