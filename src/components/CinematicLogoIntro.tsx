import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';

export const CINEMATIC_INTRO_STORAGE_KEY = 'aura_cinematic_intro_seen';

const WORDMARK_EXIT_MS = 1960;
const FLIGHT_START_MS = 2180;
const FLIGHT_DURATION_MS = 920;
const HANDOFF_BUFFER_MS = 15;
const HARD_FAILSAFE_MS = 4500;

const EASE_IGNITE = [0.16, 1, 0.3, 1] as const;
const EASE_FLIGHT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const BACKDROP_DELAY_MS = 440; // ~48% of 920ms flight
const BACKDROP_FADE_MS = FLIGHT_DURATION_MS - BACKDROP_DELAY_MS; // ~52% (480ms)

const WORDMARK_CHARS = ['A', 'U', 'R', 'A', '.', 'W', 'A', 'V'] as const;

type IntroPhase = 'idle' | 'play' | 'wordmark-exit' | 'fly' | 'done';

interface FlightTransform {
  dx: number;
  dy: number;
  scale: number;
}

const WAVE_BARS = [
  {
    x: 6,
    y: 17,
    h: 10,
    fill: 'rgba(255,255,255,0.45)',
    igniteDelay: 0.13,
    wave: [1, 1.28, 0.84, 1.12, 0.96, 1],
  },
  {
    x: 13,
    y: 11,
    h: 22,
    fill: 'rgba(255,255,255,0.8)',
    igniteDelay: 0.065,
    wave: [1, 0.72, 1.16, 0.92, 1.04, 1],
  },
  {
    x: 20,
    y: 6,
    h: 32,
    fill: '#FFFFFF',
    igniteDelay: 0,
    wave: [1, 1.24, 0.86, 1.1, 0.97, 1],
  },
  {
    x: 27,
    y: 12,
    h: 20,
    fill: '#1DB954',
    igniteDelay: 0.065,
    wave: [1, 0.78, 1.2, 0.93, 1.04, 1],
  },
  {
    x: 34,
    y: 18,
    h: 8,
    fill: 'rgba(29,185,84,0.72)',
    igniteDelay: 0.13,
    wave: [1, 1.18, 0.88, 1.1, 0.97, 1],
  },
] as const;

export function isReducedMotionPreferred(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

export function isReplayIntroRequested(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('replayIntro') === '1';
  } catch {
    return false;
  }
}

export function shouldPlayCinematicIntro(): boolean {
  if (typeof window === 'undefined') return false;
  if (isReducedMotionPreferred()) return false;
  if (isReplayIntroRequested()) return true;
  try {
    return window.sessionStorage.getItem(CINEMATIC_INTRO_STORAGE_KEY) !== '1';
  } catch {
    return true;
  }
}

function findVisibleLogoSvg(): SVGElement | HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const candidates = document.querySelectorAll<HTMLElement>('[data-intro-logo-target]');
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    return el.querySelector('svg') ?? el;
  }
  return null;
}

function measureFlight(baseSize: number): FlightTransform | null {
  const target = findVisibleLogoSvg();
  if (!target) return null;
  const rect = target.getBoundingClientRect();
  return {
    dx: rect.left + rect.width / 2 - window.innerWidth / 2,
    dy: rect.top + rect.height / 2 - window.innerHeight / 2,
    scale: rect.width / baseSize,
  };
}

interface CinematicLogoIntroProps {
  ready: boolean;
  onComplete?: () => void;
  accentColor?: string;
}

export const CinematicLogoIntro: React.FC<CinematicLogoIntroProps> = ({
  ready,
  onComplete,
  accentColor = '#1DB954',
}) => {
  const [phase, setPhase] = useState<IntroPhase>('idle');
  const [flight, setFlight] = useState<FlightTransform | null>(null);
  const [baseSize, setBaseSize] = useState<number>(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 72 : 88
  );

  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const startedRef = useRef(false);
  const finishedRef = useRef(false);
  const baseSizeRef = useRef(baseSize);
  baseSizeRef.current = baseSize;

  const savedOverflowRef = useRef<{ html: string; body: string } | null>(null);
  const timersRef = useRef<number[]>([]);

  const clearScheduled = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const restoreDomLocks = useCallback(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.removeAttribute('data-cinematic-intro');
    document.documentElement.removeAttribute('data-cinematic-intro-pending');
    if (savedOverflowRef.current) {
      document.documentElement.style.overflow = savedOverflowRef.current.html;
      document.body.style.overflow = savedOverflowRef.current.body;
      savedOverflowRef.current = null;
    }
  }, []);

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    clearScheduled();
    restoreDomLocks();
    try {
      window.sessionStorage.setItem(CINEMATIC_INTRO_STORAGE_KEY, '1');
    } catch {}
    setPhase('done');
    onCompleteRef.current?.();
  }, [clearScheduled, restoreDomLocks]);

  useLayoutEffect(() => {
    if (!ready || startedRef.current || finishedRef.current) return;
    startedRef.current = true;

    if (!shouldPlayCinematicIntro()) {
      finish();
      return;
    }

    const size = window.innerWidth < 640 ? 72 : 88;
    baseSizeRef.current = size;
    setBaseSize(size);

    savedOverflowRef.current = {
      html: document.documentElement.style.overflow,
      body: document.body.style.overflow,
    };
    document.documentElement.setAttribute('data-cinematic-intro', 'active');
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';

    setPhase('play');

    const exitTimer = window.setTimeout(() => {
      if (finishedRef.current) return;
      setPhase('wordmark-exit');
    }, WORDMARK_EXIT_MS);

    const flyTimer = window.setTimeout(() => {
      if (finishedRef.current) return;
      setFlight(measureFlight(baseSizeRef.current));
      setPhase('fly');
    }, FLIGHT_START_MS);

    const doneTimer = window.setTimeout(() => {
      finish();
    }, FLIGHT_START_MS + FLIGHT_DURATION_MS + HANDOFF_BUFFER_MS);

    const failsafeTimer = window.setTimeout(() => {
      finish();
    }, HARD_FAILSAFE_MS);

    timersRef.current.push(exitTimer, flyTimer, doneTimer, failsafeTimer);
  }, [ready, finish]);

  useEffect(() => {
    if (phase !== 'fly') return;
    const handleResize = () => {
      setFlight(measureFlight(baseSizeRef.current));
    };
    window.addEventListener('resize', handleResize, { passive: true });
    return () => window.removeEventListener('resize', handleResize);
  }, [phase]);

  useEffect(() => {
    return () => {
      clearScheduled();
      restoreDomLocks();
    };
  }, [clearScheduled, restoreDomLocks]);

  const shouldRender =
    phase !== 'done' && (phase !== 'idle' || (ready && shouldPlayCinematicIntro()));
  if (!shouldRender) return null;

  const isWordmarkVisible = phase === 'play';
  const isWordmarkExiting = phase === 'wordmark-exit';
  const isFlying = phase === 'fly';
  const hasFlightTarget = isFlying && flight !== null;

  const logoTransform = hasFlightTarget
    ? `translate3d(${flight.dx}px, ${flight.dy}px, 0) scale(${flight.scale})`
    : 'translate3d(0, 0, 0) scale(1)';

  const logoOpacity = isFlying && !hasFlightTarget ? 0 : 1;

  const wordmarkTop = `calc(50% + ${baseSize / 2 + 22}px)`;

  return (
    <div
      data-testid="cinematic-logo-intro"
      data-phase={phase === 'idle' ? 'play' : phase}
      aria-hidden="true"
      className={`fixed inset-0 z-[220] overflow-hidden select-none ${
        isFlying ? 'pointer-events-none' : 'pointer-events-auto'
      }`}
    >
      {/* Pure Solid Deep-Black Canvas Only (Zero rays, glows, streaks, or halos) */}
      <div
        data-testid="cinematic-intro-backdrop"
        className="absolute inset-0"
        style={{
          backgroundColor: '#050505',
          opacity: isFlying ? 0 : 1,
          transition: isFlying
            ? `opacity ${BACKDROP_FADE_MS}ms ${EASE_FLIGHT} ${BACKDROP_DELAY_MS}ms`
            : 'none',
          willChange: 'opacity',
        }}
      />

      {/* Editorial Letter-by-Letter Wordmark inside baseline overflow mask */}
      <div
        className="fixed left-0 right-0 overflow-hidden pointer-events-none py-1"
        style={{ top: wordmarkTop }}
      >
        <motion.div
          data-testid="cinematic-intro-wordmark"
          dir="ltr"
          className="flex items-center justify-center font-bold text-[15px] sm:text-[16px] text-white/95 whitespace-nowrap"
          initial={{ letterSpacing: '0.38em', opacity: 1, y: 0 }}
          animate={
            isWordmarkVisible
              ? { letterSpacing: '0.26em', opacity: 1, y: 0 }
              : { letterSpacing: '0.26em', opacity: 0, y: -6 }
          }
          transition={
            isWordmarkVisible
              ? { duration: 0.65, delay: 0.95, ease: EASE_IGNITE }
              : { duration: isWordmarkExiting ? 0.22 : 0.14, ease: [0.22, 1, 0.36, 1] }
          }
          style={{ paddingInlineStart: '0.26em', willChange: 'transform, opacity' }}
        >
          {WORDMARK_CHARS.map((char, idx) => {
            const isDot = char === '.';
            return (
              <motion.span
                key={idx}
                className="inline-block"
                initial={
                  isDot
                    ? { y: 14, opacity: 0, scale: 0.7, color: accentColor }
                    : { y: 14, opacity: 0 }
                }
                animate={
                  isDot
                    ? {
                        y: 0,
                        opacity: 1,
                        scale: [0.7, 1.35, 1],
                        color: [accentColor, '#39EE79', accentColor],
                      }
                    : { y: 0, opacity: 1 }
                }
                transition={
                  isDot
                    ? {
                        y: { duration: 0.42, delay: 0.95 + idx * 0.035, ease: EASE_IGNITE },
                        opacity: { duration: 0.38, delay: 0.95 + idx * 0.035, ease: EASE_IGNITE },
                        scale: {
                          duration: 0.52,
                          delay: 0.95 + idx * 0.035 + 0.1,
                          times: [0, 0.45, 1],
                          ease: 'easeOut',
                        },
                        color: {
                          duration: 0.62,
                          delay: 0.95 + idx * 0.035 + 0.08,
                          times: [0, 0.45, 1],
                          ease: 'easeInOut',
                        },
                      }
                    : {
                        duration: 0.42,
                        delay: 0.95 + idx * 0.035,
                        ease: EASE_IGNITE,
                      }
                }
                style={{ willChange: 'transform, opacity' }}
              >
                {char}
              </motion.span>
            );
          })}
        </motion.div>
      </div>

      {/* Pure 5-Bar Official SVG Mark (No card, no squircle box, no shadow) */}
      <div
        data-testid="cinematic-intro-logo"
        style={{
          position: 'fixed',
          top: '50%',
          left: '50%',
          width: baseSize,
          height: baseSize,
          marginLeft: -baseSize / 2,
          marginTop: -baseSize / 2,
          transformOrigin: 'center center',
          transform: logoTransform,
          opacity: logoOpacity,
          transition: isFlying
            ? `transform ${FLIGHT_DURATION_MS}ms ${EASE_FLIGHT}, opacity 240ms ease`
            : 'none',
          backgroundColor: 'transparent',
          willChange: 'transform, opacity',
        }}
        className="pointer-events-none"
      >
        <svg
          width={baseSize}
          height={baseSize}
          viewBox="0 0 44 44"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          style={{ display: 'block', width: '100%', height: '100%' }}
        >
          <defs>
            <clipPath id="aura-kinetic-bars-clip">
              {WAVE_BARS.map((bar, idx) => (
                <rect key={idx} x={bar.x} y={bar.y} width="4" height={bar.h} rx="2" />
              ))}
            </clipPath>
            <linearGradient id="aura-kinetic-sheen-grad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(255,255,255,0)" />
              <stop offset="46%" stopColor="rgba(255,255,255,0.72)" />
              <stop offset="54%" stopColor="rgba(255,255,255,0.72)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0)" />
            </linearGradient>
          </defs>

          {/* Phase 1 Emergence (micro-dots -> bars) + Phase 2 Dual-Wave Equalizer Signature */}
          {WAVE_BARS.map((bar, idx) => {
            const isEmeraldPrimary = idx === 3;
            const isEmeraldSecondary = idx === 4;
            const barFillAnim = isEmeraldPrimary
              ? [accentColor, '#34E572', accentColor]
              : isEmeraldSecondary
              ? ['rgba(29,185,84,0.72)', 'rgba(52,229,114,0.96)', 'rgba(29,185,84,0.72)']
              : undefined;

            return (
              <motion.g
                key={idx}
                style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
                initial={{ scaleY: 0.08, opacity: 0 }}
                animate={{ scaleY: [0.08, 1.1, 1], opacity: [0, 1, 1] }}
                transition={{
                  duration: 0.5,
                  delay: bar.igniteDelay,
                  times: [0, 0.72, 1],
                  ease: EASE_IGNITE,
                }}
              >
                <motion.rect
                  x={bar.x}
                  y={bar.y}
                  width="4"
                  height={bar.h}
                  rx="2"
                  fill={isEmeraldPrimary ? accentColor : bar.fill}
                  style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
                  initial={{ scaleY: 1 }}
                  animate={
                    barFillAnim
                      ? { scaleY: [...bar.wave], fill: barFillAnim }
                      : { scaleY: [...bar.wave] }
                  }
                  transition={
                    barFillAnim
                      ? {
                          scaleY: {
                            duration: 0.82,
                            delay: 0.65 + idx * 0.055,
                            times: [0, 0.28, 0.52, 0.72, 0.88, 1],
                            ease: 'easeInOut',
                          },
                          fill: {
                            duration: 0.66,
                            delay: 0.68 + idx * 0.055,
                            times: [0, 0.45, 1],
                            ease: 'easeInOut',
                          },
                        }
                      : {
                          duration: 0.82,
                          delay: 0.65 + idx * 0.055,
                          times: [0, 0.28, 0.52, 0.72, 0.88, 1],
                          ease: 'easeInOut',
                        }
                  }
                />
              </motion.g>
            );
          })}

          {/* Strictly Clipped Internal Specular Sheen (Never spills outside the 5 bars) */}
          <g clipPath="url(#aura-kinetic-bars-clip)" pointerEvents="none">
            <motion.rect
              x={-26}
              y={-6}
              width="20"
              height="56"
              fill="url(#aura-kinetic-sheen-grad)"
              style={{ transformOrigin: '22px 22px', rotate: -20 }}
              initial={{ x: -26, opacity: 0 }}
              animate={{ x: 52, opacity: [0, 0.92, 0.92, 0] }}
              transition={{
                duration: 0.64,
                delay: 0.72,
                times: [0, 0.2, 0.8, 1],
                ease: [0.22, 1, 0.36, 1],
              }}
            />
          </g>
        </svg>
      </div>
    </div>
  );
};
