import { DeckChannel as CoreDeckChannel } from '../core/DeckChannel';
import { AutoMixMode, AutoMixStyle } from '../types';
import { createTimerWorker, TimerWorkerController } from '../../../lib/timerWorker';

export class AutoMixController {
  private ctx: AudioContext | null = null;
  private isTransitionActive = false;
  private activeAbortController: AbortController | null = null;
  private activeTimer: TimerWorkerController | null = null;

  // Echo Out Web Audio DSP Nodes
  private delayNode: DelayNode | null = null;
  private delayFeedbackGain: GainNode | null = null;
  private delayFilter: BiquadFilterNode | null = null;
  private delaySendGain: GainNode | null = null;
  private delayWetGain: GainNode | null = null;

  constructor(ctx?: AudioContext) {
    if (ctx) {
      this.ctx = ctx;
    }
  }

  public setContext(ctx: AudioContext): void {
    this.ctx = ctx;
  }

  public getIsTransitionActive(): boolean {
    return this.isTransitionActive;
  }

  public cancelTransition(deckA?: any, deckB?: any): void {
    this.stopTransitionTimer();
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    this.isTransitionActive = false;

    if (deckA) {
      if (typeof deckA.resetFilter === 'function') deckA.resetFilter();
      if (typeof deckA.resetBassGain === 'function') deckA.resetBassGain();
      if (typeof deckA.setPlaybackRate === 'function') deckA.setPlaybackRate(1.0);
      if (typeof deckA.setFaderGain === 'function') deckA.setFaderGain(1.0, 0);
      if (typeof deckA.setVolume === 'function') deckA.setVolume(1.0, 0);
    }
    if (deckB) {
      if (typeof deckB.resetFilter === 'function') deckB.resetFilter();
      if (typeof deckB.resetBassGain === 'function') deckB.resetBassGain();
      if (typeof deckB.setPlaybackRate === 'function') deckB.setPlaybackRate(1.0);
      if (typeof deckB.setFaderGain === 'function') deckB.setFaderGain(0, 0);
      if (typeof deckB.setVolume === 'function') deckB.setVolume(0, 0);
    }
    this.teardownEchoNodes();
  }

  private stopTransitionTimer(): void {
    if (this.activeTimer) {
      try {
        this.activeTimer.terminate();
      } catch {}
      this.activeTimer = null;
    }
  }

  public async executeTransition(
    outgoingDeck: any,
    incomingDeck: any,
    mode: AutoMixMode | AutoMixStyle = 'crossfade',
    durationSec: number = 4,
    ctxOverride?: AudioContext | null,
    onProgress?: (progress: number) => void,
    echoTarget?: AudioNode | null
  ): Promise<void> {
    if (ctxOverride) {
      this.ctx = ctxOverride;
    }

    const clampedDuration = Math.max(1.0, Math.min(30.0, durationSec));
    const normalizedMode = (mode || 'crossfade').toString().replace('_', '-') as AutoMixMode;

    // Check if this is the new Core DeckChannel (with getFaderGainNode)
    if (typeof outgoingDeck.getFaderGainNode === 'function' && typeof incomingDeck.getFaderGainNode === 'function') {
      return this.executeCoreTransition(outgoingDeck, incomingDeck, normalizedMode, clampedDuration);
    }

    // Otherwise run legacy DeckChannel transition
    this.cancelTransition(outgoingDeck, incomingDeck);
    this.isTransitionActive = true;
    const abortCtrl = new AbortController();
    this.activeAbortController = abortCtrl;

    try {
      switch (mode) {
        case 'vinyl_brake':
        case 'vinyl-brake':
          await this.runVinylBrake(outgoingDeck, incomingDeck, clampedDuration, abortCtrl.signal, onProgress);
          break;
        case 'filter_sweep':
        case 'filter-sweep':
          await this.runFilterSweep(outgoingDeck, incomingDeck, clampedDuration, abortCtrl.signal, onProgress);
          break;
        case 'echo_out':
        case 'echo-out':
          await this.runEchoOut(outgoingDeck, incomingDeck, clampedDuration, this.ctx, abortCtrl.signal, onProgress, echoTarget);
          break;
        case 'crossfade':
        default:
          await this.runEqualPowerCrossfade(outgoingDeck, incomingDeck, clampedDuration, abortCtrl.signal, onProgress);
          break;
      }
    } finally {
      this.stopTransitionTimer();
      this.isTransitionActive = false;
      this.activeAbortController = null;
      if (outgoingDeck.resetFilter) outgoingDeck.resetFilter();
      if (outgoingDeck.resetBassGain) outgoingDeck.resetBassGain();
      if (outgoingDeck.setPlaybackRate) outgoingDeck.setPlaybackRate(1.0);
      if (incomingDeck.resetFilter) incomingDeck.resetFilter();
      if (incomingDeck.resetBassGain) incomingDeck.resetBassGain();
      if (incomingDeck.setPlaybackRate) incomingDeck.setPlaybackRate(1.0);
      this.teardownEchoNodes();
    }
  }

  // --- Core DeckChannel (Mathematical Web Audio Curves) ---

  private executeCoreTransition(
    outgoingDeck: CoreDeckChannel,
    incomingDeck: CoreDeckChannel,
    mode: AutoMixMode,
    durationSec: number
  ): Promise<void> {
    return new Promise((resolve) => {
      if (!this.ctx) {
        outgoingDeck.pause();
        incomingDeck.play(0);
        resolve();
        return;
      }

      const now = this.ctx.currentTime;
      incomingDeck.play(0);

      switch (mode) {
        case 'crossfade':
          this.applyEqualPowerCrossfade(outgoingDeck, incomingDeck, now, durationSec);
          break;
        case 'vinyl-brake':
          this.applyVinylBrake(outgoingDeck, incomingDeck, now, durationSec);
          break;
        case 'echo-out':
          this.applyEchoOut(outgoingDeck, incomingDeck, now, durationSec);
          break;
        case 'filter-sweep':
          this.applyFilterSweep(outgoingDeck, incomingDeck, now, durationSec);
          break;
        default:
          this.applyEqualPowerCrossfade(outgoingDeck, incomingDeck, now, durationSec);
          break;
      }

      setTimeout(() => {
        outgoingDeck.pause();
        resolve();
      }, durationSec * 1000);
    });
  }

  private applyEqualPowerCrossfade(
    outDeck: CoreDeckChannel,
    inDeck: CoreDeckChannel,
    startTime: number,
    duration: number
  ): void {
    const steps = 30;
    const interval = duration / steps;

    for (let i = 0; i <= steps; i++) {
      const t = startTime + i * interval;
      const progress = i / steps;
      const gainOut = Math.cos(progress * 0.5 * Math.PI);
      const gainIn = Math.sin(progress * 0.5 * Math.PI);

      outDeck.getFaderGainNode().gain.setValueAtTime(gainOut, t);
      inDeck.getFaderGainNode().gain.setValueAtTime(gainIn, t);
    }
  }

  private applyVinylBrake(
    outDeck: CoreDeckChannel,
    inDeck: CoreDeckChannel,
    startTime: number,
    duration: number
  ): void {
    const filter = outDeck.getFilterNode();
    filter.frequency.setValueAtTime(20000, startTime);
    filter.frequency.exponentialRampToValueAtTime(120, startTime + duration * 0.8);

    outDeck.getFaderGainNode().gain.setValueAtTime(1.0, startTime);
    outDeck.getFaderGainNode().gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    inDeck.setFaderGain(0, 0);
    inDeck.getFaderGainNode().gain.linearRampToValueAtTime(1.0, startTime + duration * 0.5);
  }

  private applyEchoOut(
    outDeck: CoreDeckChannel,
    inDeck: CoreDeckChannel,
    startTime: number,
    duration: number
  ): void {
    if (!this.ctx) return;
    const delay = this.ctx.createDelay();
    const feedback = this.ctx.createGain();

    delay.delayTime.setValueAtTime(0.35, startTime);
    feedback.gain.setValueAtTime(0.65, startTime);
    feedback.gain.exponentialRampToValueAtTime(0.01, startTime + duration);

    outDeck.outputNode.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(this.ctx.destination);

    outDeck.getFaderGainNode().gain.setValueAtTime(1.0, startTime);
    outDeck.getFaderGainNode().gain.setValueAtTime(0.0, startTime + 0.1);

    inDeck.getFaderGainNode().gain.setValueAtTime(0, startTime);
    inDeck.getFaderGainNode().gain.linearRampToValueAtTime(1.0, startTime + 0.8);

    setTimeout(() => {
      try {
        delay.disconnect();
        feedback.disconnect();
      } catch {}
    }, duration * 1000);
  }

  private applyFilterSweep(
    outDeck: CoreDeckChannel,
    inDeck: CoreDeckChannel,
    startTime: number,
    duration: number
  ): void {
    const outFilter = outDeck.getFilterNode();
    outFilter.Q.setValueAtTime(8, startTime);
    outFilter.frequency.setValueAtTime(20000, startTime);
    outFilter.frequency.exponentialRampToValueAtTime(200, startTime + duration);

    outDeck.getFaderGainNode().gain.setValueAtTime(1.0, startTime);
    outDeck.getFaderGainNode().gain.linearRampToValueAtTime(0.0, startTime + duration);

    const inFilter = inDeck.getFilterNode();
    inFilter.frequency.setValueAtTime(250, startTime);
    inFilter.frequency.exponentialRampToValueAtTime(20000, startTime + duration);
    inDeck.getFaderGainNode().gain.setValueAtTime(0.0, startTime);
    inDeck.getFaderGainNode().gain.linearRampToValueAtTime(1.0, startTime + duration * 0.7);
  }

  // --- Legacy DeckChannel Algorithms ---

  private async waitForIncomingReady(incoming: any, signal: AbortSignal, timeoutMs = 4000): Promise<void> {
    const audio: HTMLAudioElement | undefined = incoming?.audio;
    if (!audio || audio.readyState >= 2) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        audio.removeEventListener('canplay', finish);
        audio.removeEventListener('loadeddata', finish);
        audio.removeEventListener('error', finish);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      signal.addEventListener('abort', finish, { once: true });
      audio.addEventListener('canplay', finish, { once: true });
      audio.addEventListener('loadeddata', finish, { once: true });
      audio.addEventListener('error', finish, { once: true });
    });
  }

  /**
   * Background-safe Web Worker timed envelope driver.
   * Unlike requestAnimationFrame, Web Worker ticks continue running when browser tabs
   * are backgrounded or mobile screens are locked during active playback.
   */
  private runTimedTransitionLoop(
    durationMs: number,
    signal: AbortSignal,
    onTick: (progress: number) => void,
    onComplete: () => void,
    abortMessage = 'AutoMix transition aborted'
  ): Promise<void> {
    const startTime = performance.now();
    this.stopTransitionTimer();

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const worker = createTimerWorker();
      this.activeTimer = worker;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        clearTimeout(hardCapTimer);
        worker.terminate();
        if (this.activeTimer === worker) {
          this.activeTimer = null;
        }
        if (err) {
          reject(err);
        } else {
          onComplete();
          resolve();
        }
      };

      const onAbort = () => finish(new Error(abortMessage));
      if (signal.aborted) {
        finish(new Error(abortMessage));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });

      const step = () => {
        if (settled) return;
        if (signal.aborted) {
          finish(new Error(abortMessage));
          return;
        }
        const elapsed = performance.now() - startTime;
        const progress = Math.min(1.0, Math.max(0, elapsed / durationMs));
        onTick(progress);
        if (progress >= 1.0) {
          finish();
        }
      };

      // Hard fallback timeout ensures completion even in restricted Worker environments
      const hardCapTimer = setTimeout(() => {
        if (!settled) {
          onTick(1.0);
          finish();
        }
      }, durationMs + 120);

      worker.onTick(step);
      step();
      worker.start(30);
    });
  }

  private async runEqualPowerCrossfade(
    outgoing: any,
    incoming: any,
    durationSec: number,
    signal: AbortSignal,
    onProgress?: (p: number) => void
  ): Promise<void> {
    const durationMs = durationSec * 1000;

    incoming.setVolume(0, 0);
    // Warm Bass-Cut (-10dB) on incoming until bass-swap avoids bass mud without gutting energy
    if (typeof incoming.setBassGain === 'function') {
      incoming.setBassGain(-10, 0);
    }
    await this.waitForIncomingReady(incoming, signal);
    if (signal.aborted) throw new Error('AutoMix transition aborted');
    await incoming.play();

    await this.runTimedTransitionLoop(
      durationMs,
      signal,
      (progress) => {
        // Asymmetric constant-loudness S-curve: holds outgoing presence early while incoming rises warmly
        const outVol = Math.cos(Math.pow(progress, 1.2) * 0.5 * Math.PI);
        const inVol = Math.sin(Math.pow(progress, 0.72) * 0.5 * Math.PI);

        outgoing.setVolume(outVol, 0.035);
        incoming.setVolume(inVol, 0.035);

        if (typeof outgoing.setBassGain === 'function' && typeof incoming.setBassGain === 'function') {
          if (progress < 0.25) {
            outgoing.setBassGain(0, 0.05);
            incoming.setBassGain(-10, 0.05);
          } else if (progress <= 0.6) {
            const swapProg = (progress - 0.25) / 0.35;
            outgoing.setBassGain(-10.0 * swapProg, 0.05);
            incoming.setBassGain(-10.0 * (1.0 - swapProg), 0.05);
          } else {
            outgoing.setBassGain(-10, 0.05);
            incoming.setBassGain(0, 0.05);
          }
        }

        onProgress?.(progress);
      },
      () => {
        outgoing.stop();
        outgoing.setVolume(0, 0);
        if (typeof outgoing.resetBassGain === 'function') outgoing.resetBassGain();
        incoming.setVolume(1.0, 0.02);
        if (typeof incoming.resetBassGain === 'function') incoming.resetBassGain();
      },
      'AutoMix transition aborted'
    );
  }

  private async runVinylBrake(
    outgoing: any,
    incoming: any,
    durationSec: number,
    signal: AbortSignal,
    onProgress?: (p: number) => void
  ): Promise<void> {
    const durationMs = Math.max(2200, Math.min(7000, durationSec * 1000));

    incoming.setVolume(0, 0);
    await this.waitForIncomingReady(incoming, signal);
    if (signal.aborted) throw new Error('Vinyl brake aborted');

    let incomingStarted = false;
    let outgoingStopped = false;
    const brakeEnd = 0.72;
    const inStart = 0.28;
    const inFull = 0.88;

    await this.runTimedTransitionLoop(
      durationMs,
      signal,
      (progress) => {
        if (progress <= brakeEnd) {
          const brakeP = progress / brakeEnd;
          // HTMLAudioElement playbackRate valid hardware range on Chromium is [0.25, 4.0]
          const rate = Math.max(0.25, 1.0 - 0.75 * Math.pow(brakeP, 1.35));
          outgoing.setPlaybackRate(rate);

          const cutoff = Math.max(320, 16000 * Math.pow(1.0 - brakeP, 1.5));
          outgoing.setFilter('lowpass', cutoff, 1.8, 0.03);
          outgoing.setVolume(Math.cos(brakeP * 0.5 * Math.PI), 0.035);
        } else if (!outgoingStopped) {
          outgoingStopped = true;
          outgoing.stop();
          outgoing.setVolume(0, 0);
          outgoing.setPlaybackRate(1.0);
          outgoing.resetFilter();
        }

        if (progress >= inStart && !incomingStarted) {
          incomingStarted = true;
          incoming.play().catch(() => {});
        }

        if (incomingStarted) {
          const inP = Math.min(1.0, (progress - inStart) / (inFull - inStart));
          incoming.setVolume(Math.sin(inP * 0.5 * Math.PI), 0.035);
        }

        const uiProgress = progress < inStart
          ? (progress / inStart) * 0.45
          : 0.45 + ((progress - inStart) / (1.0 - inStart)) * 0.55;
        onProgress?.(Math.min(1.0, uiProgress));
      },
      () => {
        if (!outgoingStopped) {
          outgoing.stop();
          outgoing.setVolume(0, 0);
          outgoing.setPlaybackRate(1.0);
          outgoing.resetFilter();
        }
        if (!incomingStarted) {
          incoming.play().catch(() => {});
        }
        incoming.setVolume(1.0, 0.02);
        onProgress?.(1.0);
      },
      'Vinyl brake aborted'
    );
  }

  private async runFilterSweep(
    outgoing: any,
    incoming: any,
    durationSec: number,
    signal: AbortSignal,
    onProgress?: (p: number) => void
  ): Promise<void> {
    const durationMs = durationSec * 1000;

    incoming.setVolume(0, 0);
    incoming.setFilter('lowpass', 320, 1.2, 0);
    await this.waitForIncomingReady(incoming, signal);
    if (signal.aborted) throw new Error('Filter sweep aborted');
    await incoming.play();

    await this.runTimedTransitionLoop(
      durationMs,
      signal,
      (progress) => {
        const outFreq = 20 + 4400 * Math.pow(progress, 1.6);
        outgoing.setFilter('highpass', outFreq, 1.5, 0.03);
        outgoing.setVolume(Math.cos(Math.pow(progress, 1.15) * 0.5 * Math.PI), 0.035);

        const inFreq = 320 + 19680 * Math.pow(progress, 1.35);
        incoming.setFilter('lowpass', inFreq, 1.1, 0.03);
        incoming.setVolume(Math.sin(Math.pow(progress, 0.75) * 0.5 * Math.PI), 0.035);

        onProgress?.(progress);
      },
      () => {
        outgoing.stop();
        outgoing.resetFilter();
        outgoing.setVolume(0, 0);
        incoming.resetFilter();
        incoming.setVolume(1.0, 0.02);
      },
      'Filter sweep aborted'
    );
  }

  private async runEchoOut(
    outgoing: any,
    incoming: any,
    durationSec: number,
    ctx: AudioContext | null,
    signal: AbortSignal,
    onProgress?: (p: number) => void,
    echoTarget?: AudioNode | null
  ): Promise<void> {
    const durationMs = durationSec * 1000;

    incoming.setVolume(0, 0);
    await this.waitForIncomingReady(incoming, signal);
    if (signal.aborted) throw new Error('Echo out aborted');

    // Construct real Web Audio dub-echo delay chain tapping outgoing pre-fader output
    const activeCtx = ctx || this.ctx;
    const preFaderNode = typeof outgoing.getPreFaderSendNode === 'function' ? outgoing.getPreFaderSendNode() : null;
    if (activeCtx && preFaderNode) {
      try {
        this.teardownEchoNodes();
        const now = activeCtx.currentTime;
        this.delaySendGain = activeCtx.createGain();
        this.delaySendGain.gain.setValueAtTime(1.0, now);

        this.delayFilter = activeCtx.createBiquadFilter();
        this.delayFilter.type = 'lowpass';
        this.delayFilter.frequency.setValueAtTime(2200, now);
        this.delayFilter.Q.setValueAtTime(0.7, now);

        this.delayNode = activeCtx.createDelay(2.0);
        this.delayNode.delayTime.setValueAtTime(0.375, now);

        this.delayFeedbackGain = activeCtx.createGain();
        this.delayFeedbackGain.gain.setValueAtTime(0.58, now);

        this.delayWetGain = activeCtx.createGain();
        this.delayWetGain.gain.setValueAtTime(0.65, now);

        preFaderNode.connect(this.delaySendGain);
        this.delaySendGain.connect(this.delayFilter);
        this.delayFilter.connect(this.delayNode);
        this.delayNode.connect(this.delayFeedbackGain);
        this.delayFeedbackGain.connect(this.delayFilter);
        this.delayNode.connect(this.delayWetGain);
        this.delayWetGain.connect(echoTarget || activeCtx.destination);
      } catch (err) {
        console.warn('[AutoMix] Echo delay graph notice:', err);
        this.teardownEchoNodes();
      }
    }

    await incoming.play();

    await this.runTimedTransitionLoop(
      durationMs,
      signal,
      (progress) => {
        const dryOutP = Math.min(1.0, progress / 0.55);
        const outVol = Math.cos(dryOutP * 0.5 * Math.PI);
        const inP = progress >= 0.15 ? Math.min(1.0, (progress - 0.15) / 0.75) : 0;
        const inVol = Math.sin(Math.pow(inP, 0.78) * 0.5 * Math.PI);

        outgoing.setVolume(outVol, 0.035);
        incoming.setVolume(inVol, 0.035);

        if (activeCtx && this.delaySendGain && this.delayFeedbackGain && this.delayWetGain) {
          const t = activeCtx.currentTime;
          const sendVal = progress <= 0.35 ? 1.0 : Math.max(0, 1.0 - (progress - 0.35) / 0.2);
          const fbVal = progress <= 0.65 ? 0.58 : Math.max(0.04, 0.58 * (1.0 - (progress - 0.65) / 0.35));
          const wetVal = 0.65 * Math.max(0, 1.0 - Math.pow(progress, 1.6));
          this.delaySendGain.gain.setTargetAtTime(sendVal, t, 0.02);
          this.delayFeedbackGain.gain.setTargetAtTime(fbVal, t, 0.02);
          this.delayWetGain.gain.setTargetAtTime(wetVal, t, 0.02);
        }

        onProgress?.(progress);
      },
      () => {
        outgoing.stop();
        outgoing.setVolume(0, 0);
        incoming.setVolume(1.0, 0.02);
        this.teardownEchoNodes();
      },
      'Echo out aborted'
    );
  }

  private teardownEchoNodes(): void {
    if (this.delaySendGain) {
      try { this.delaySendGain.disconnect(); } catch {}
      this.delaySendGain = null;
    }
    if (this.delayWetGain) {
      try { this.delayWetGain.disconnect(); } catch {}
      this.delayWetGain = null;
    }
    if (this.delayNode) {
      try { this.delayNode.disconnect(); } catch {}
      this.delayNode = null;
    }
    if (this.delayFeedbackGain) {
      try { this.delayFeedbackGain.disconnect(); } catch {}
      this.delayFeedbackGain = null;
    }
    if (this.delayFilter) {
      try { this.delayFilter.disconnect(); } catch {}
      this.delayFilter = null;
    }
  }

  public static generateEqualPowerCurves(points = 64): {
    outgoingCurve: Float32Array;
    incomingCurve: Float32Array;
  } {
    const outgoing = new Float32Array(points);
    const incoming = new Float32Array(points);
    for (let i = 0; i < points; i++) {
      const x = i / (points - 1);
      outgoing[i] = Math.cos(x * 0.5 * Math.PI);
      incoming[i] = Math.sin(x * 0.5 * Math.PI);
    }
    return { outgoingCurve: outgoing, incomingCurve: incoming };
  }
}
