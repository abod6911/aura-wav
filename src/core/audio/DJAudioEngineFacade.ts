import { Track } from '../../types';
import { DeckChannel } from './DeckChannel';
import { AutoMixController } from './dsp/AutoMixController';
import { EffectsChain } from './dsp/EffectsChain';
import { HapticsEngine } from './dsp/HapticsEngine';
import { LoudnessNormalizer } from './dsp/LoudnessNormalizer';
import { createAudioTimerWorker, AudioTimerController } from './workers/audioTimer.worker';
import { AutoMixStyle, DeckChannelName, ReverbSpace } from './types';
import { getAudioFileFromStorage } from '../../services/storageManager';
import {
  getTrack as getOfflineTrack,
  createTrackBlobUrl,
  registerBlobUrlInUseGuard,
} from '../../utils/offlineStorage';
import { resolvePlayableStream } from '../../services/streamingEngine';
import { SpatialReverbEngine, SpatialMode } from './dsp/SpatialReverbEngine';
import { VocalAttenuator } from './dsp/VocalAttenuator';
import { AuraDspNode } from './worklets/auraDspProcessor';
import { SmartAudioBufferPool } from './AudioBufferPool';
import {
  scheduleBackgroundAnalysis,
  type AcousticAnalysisResult,
} from '../../services/audioAnalysisService';
import {
  isDirectNativeAudioMode,
  isIOSDevice,
  isCapacitorNative,
  canAdjustElementVolume,
  isDevLocalServer,
  setMobileDspEnabled,
} from './deviceAudioPolicy';
import { createTimerWorker } from '../../lib/timerWorker';

export interface DJEngineCallbacks {
  onTrackEnded?: () => void;
  onPlaybackStateChange?: (isPlaying: boolean) => void;
  onBufferingStateChange?: (isBuffering: boolean) => void;
  onTimeUpdate?: (currentTime: number, duration: number) => void;
  onPreloadNeeded?: (track: Track) => void;
  onAutoMixNeeded?: (style: AutoMixStyle, duration: number) => void;
  onMidpointReached?: (track: Track) => void;
  onTransitionComplete?: (track: Track) => void;
  onAutoMixStateChange?: (isMixing: boolean, style: AutoMixStyle) => void;
  onTrackError?: (track: Track | null, error: any) => void;
  onNetworkStalled?: (track: Track | null, currentTime: number) => void;
  onAcousticMetricsResolved?: (trackId: string, metrics: AcousticAnalysisResult) => void;
}

export class DJAudioEngineFacade {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  // Deck Channels
  public channelA: DeckChannel;
  public channelB: DeckChannel;
  private activeChannelName: DeckChannelName = 'A';

  // Subsystems
  private autoMix: AutoMixController;
  private effects: EffectsChain;
  private haptics: HapticsEngine;
  private normalizer: LoudnessNormalizer;
  private timerWorker: AudioTimerController;
  private spatialEngine: SpatialReverbEngine | null = null;
  private vocalAttenuator: VocalAttenuator | null = null;
  private auraDspNode: AuraDspNode | null = null;
  private currentSpatialMode: SpatialMode = 'off';
  private isKaraokeEnabled = false;
  private currentKaraokeLevel = 0.85;

  // AutoMix & Transition Configuration
  private automixEnabled = true;
  private automixDuration = 6.0;
  private automixStyle: AutoMixStyle = 'crossfade';
  private isAutoMixing = false;
  private isPreparingTransition = false;
  private autoMixTriggered = false;
  private preloadTriggered = false;
  private isUnlocked = false;
  private isSwitchingTrack = false;
  private trackSwitchSeq = 0;
  private transitionIncomingDeck: DeckChannel | null = null;
  private hasCrossedMidpoint = false;

  // Master Volume & Fade
  private masterVolume = 1.0;
  private isDucked = false;

  // Callbacks
  private callbacks: DJEngineCallbacks = {};

  // Timing throttle
  private lastTimeUpdate = 0;

  // iOS Background Survival & Keep-Alive Bridge
  private keepAliveAudio: HTMLAudioElement | null = null;
  private keepAliveBlobUrl: string | null = null;
  private managedAudioObjectUrls = new Set<string>();

  /**
   * Generates a real 1-second 8kHz 8-bit silent PCM WAV Blob URL.
   * Unlike a 0-byte WAV header, real PCM frames hold iOS CoreAudio active in the background
   * across async track transitions when the iPhone screen is locked.
   */
  private getSilentKeepAliveUrl(): string {
    if (this.keepAliveBlobUrl) return this.keepAliveBlobUrl;
    try {
      const sampleRate = 8000;
      const numSamples = sampleRate; // 1.0 second of silence
      const buffer = new ArrayBuffer(44 + numSamples);
      const view = new DataView(buffer);
      const writeStr = (offset: number, str: string) => {
        for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
      };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + numSamples, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true); // PCM chunk size
      view.setUint16(20, 1, true); // PCM format
      view.setUint16(22, 1, true); // mono
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate, true); // byte rate
      view.setUint16(32, 1, true); // block align
      view.setUint16(34, 8, true); // 8-bit unsigned PCM
      writeStr(36, 'data');
      view.setUint32(40, numSamples, true);
      // 8-bit unsigned PCM silence is 0x80 (128)
      new Uint8Array(buffer, 44).fill(128);
      this.keepAliveBlobUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
      return this.keepAliveBlobUrl;
    } catch {
      return 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
    }
  }


  constructor() {
    this.channelA = new DeckChannel('A');
    this.channelB = new DeckChannel('B');
    this.autoMix = new AutoMixController();
    this.effects = new EffectsChain();
    this.haptics = new HapticsEngine();
    this.haptics.setEnabled(false);
    this.normalizer = new LoudnessNormalizer();
    this.timerWorker = createAudioTimerWorker(20);

    this.setupAudioListeners(this.channelA);
    this.setupAudioListeners(this.channelB);
    this.setupTimerLoop();
    this.setupVisibilityAndResumeHandlers();
    this.setupDeviceChangeHandler();

    // Prevent offlineStorage delayed revocation timers from EVER revoking a blob: URL
    // that is still actively loaded or playing on either deck.
    registerBlobUrlInUseGuard(
      (url) =>
        url === this.channelA.objectUrl ||
        url === this.channelA.audio.src ||
        url === this.channelB.objectUrl ||
        url === this.channelB.audio.src
    );
  }

  
  // --- Managed Audio ObjectURLs (Zero-Leak Lifecycle) ---
  public createManagedAudioUrl(blob: Blob, deck: 'A' | 'B' | 'default' = 'default'): string {
    const safeDelayMs = Math.max(5000, (this.automixDuration + 3) * 1000);
    const url = createTrackBlobUrl(blob, deck, safeDelayMs);
    this.managedAudioObjectUrls.add(url);
    return url;
  }

  public revokeManagedAudioUrl(url?: string | null): void {
    if (!url || !url.startsWith('blob:')) return;
    if (this.managedAudioObjectUrls.has(url)) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
      this.managedAudioObjectUrls.delete(url);
    }
  }

  public purgeUnusedObjectUrls(): void {
    const activeUrlA = this.channelA.objectUrl;
    const activeSrcA = this.channelA.audio.src;
    const activeUrlB = this.channelB.objectUrl;
    const activeSrcB = this.channelB.audio.src;
    for (const url of this.managedAudioObjectUrls) {
      if (url !== activeUrlA && url !== activeSrcA && url !== activeUrlB && url !== activeSrcB) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
        this.managedAudioObjectUrls.delete(url);
      }
    }
  }

  // --- iOS Background Survival & Keep-Alive Bridge ---
  public initIosKeepAliveBridge(): void {
    // Only iOS WebKit requires a silent keep-alive audio element; on Android/Desktop
    // a secondary looping <audio> triggers AudioMixer pops & Bluetooth A2DP glitches.
    if (typeof document === 'undefined' || !isIOSDevice()) return;
    if (!this.keepAliveAudio) {
      let el = document.getElementById('aura-ios-keepalive') as HTMLAudioElement;
      if (!el) {
        el = document.createElement('audio');
        el.id = 'aura-ios-keepalive';
        el.style.position = 'fixed';
        el.style.width = '1px';
        el.style.height = '1px';
        el.style.opacity = '0.001';
        el.style.pointerEvents = 'none';
        el.style.zIndex = '-1';
        el.setAttribute('playsinline', 'true');
        el.setAttribute('webkit-playsinline', 'true');
        el.setAttribute('x-webkit-airplay', 'deny');
        el.loop = true;
        el.src = this.getSilentKeepAliveUrl();
        document.body.appendChild(el);
      }
      this.keepAliveAudio = el;
    }
  }

  /**
   * Native iOS Safari / WKWebView AirPlay & Bluetooth Audio Route Picker support.
   */
  public canShowAirPlayPicker(): boolean {
    const active = this.activeChannelName === 'A' ? this.channelA : this.channelB;
    return Boolean(active?.audio && typeof (active.audio as any).webkitShowPlaybackTargetPicker === 'function');
  }

  public showAirPlayPicker(): boolean {
    const active = this.activeChannelName === 'A' ? this.channelA : this.channelB;
    if (active?.audio && typeof (active.audio as any).webkitShowPlaybackTargetPicker === 'function') {
      try {
        (active.audio as any).webkitShowPlaybackTargetPicker();
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  public startIosKeepAlive(): void {
    if (!isIOSDevice()) return;
    this.initIosKeepAliveBridge();
    if (this.keepAliveAudio && this.keepAliveAudio.paused) {
      this.keepAliveAudio.volume = 0.001;
      this.keepAliveAudio.play().catch(() => {});
    }
  }

  public pauseIosKeepAlive(): void {
    if (this.keepAliveAudio && !this.keepAliveAudio.paused) {
      this.keepAliveAudio.pause();
    }
  }

  // --- AudioContext Initialization & Priming ---

  public async initContext(): Promise<AudioContext | null> {
    if (isDirectNativeAudioMode()) {
      return null;
    }

    if (!this.ctx && typeof window !== 'undefined') {
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          // Use 'playback' buffer sizing so Bluetooth A2DP & car stereos never underrun/crackle
          this.ctx = new AudioCtx({ latencyHint: 'playback' });
        }
      } catch (err) {
        console.warn('[DJAudioEngine] AudioContext creation error:', err);
      }
    }

    if (this.ctx && !this.masterGain) {
      try {
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(this.masterVolume, this.ctx.currentTime);

        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.8;

        // Initialize Studio AuraDspNode (Mid-Side Vocal Attenuator + Tube Warmth AudioWorklet)
        this.auraDspNode = new AuraDspNode(this.ctx);
        if (this.isKaraokeEnabled) {
          this.auraDspNode.setParams({ vocalCut: this.currentKaraokeLevel });
        }

        // Initialize EffectsChain (EQ + Mega Bass + Lookahead Brickwall Limiter)
        const chainNodes = this.effects.init(this.ctx);

        // Initialize SpatialReverbEngine (HRTF 8D + 140Hz Center Bass Anchor)
        this.spatialEngine = new SpatialReverbEngine(this.ctx);
        if (this.currentSpatialMode !== 'off') {
          this.spatialEngine.setMode(this.currentSpatialMode);
        }

        // Audiophile Studio Graph Routing:
        // Deck Channels -> AuraDspNode -> EffectsChain -> SpatialEngine -> Analyser -> MasterGain -> Destination
        this.channelA.bindAudioGraph(this.ctx, this.auraDspNode.input);
        this.channelB.bindAudioGraph(this.ctx, this.auraDspNode.input);
        this.auraDspNode.output.connect(chainNodes.input);
        chainNodes.output.connect(this.spatialEngine.input);
        this.spatialEngine.output.connect(this.analyser);
        this.analyser.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);
      } catch (err) {
        console.warn('[DJAudioEngine] DSP initialization notice:', err);
      }
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {}
    }

    if (this.ctx) {
      this.ctx.onstatechange = () => {
        if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx as any).state === 'interrupted') && this.isPlaying()) {
          this.ctx.resume().catch(() => {});
          this.startIosKeepAlive();
        }
      };
    }

    return this.ctx;
  }

  public ensureChannelsAttached(): void {
    if (typeof document === 'undefined' || !document.body) return;
    [this.channelA, this.channelB].forEach((ch) => {
      if (ch && ch.audio && !document.body.contains(ch.audio)) {
        ch.audio.style.position = 'fixed';
        ch.audio.style.bottom = '0';
        ch.audio.style.left = '0';
        ch.audio.style.width = '1px';
        ch.audio.style.height = '1px';
        ch.audio.style.opacity = '0.001';
        ch.audio.style.pointerEvents = 'none';
        ch.audio.style.zIndex = '-1';
        ch.audio.setAttribute('playsinline', 'true');
        ch.audio.setAttribute('webkit-playsinline', 'true');
        document.body.appendChild(ch.audio);
      }
    });
  }

  public beginTrackSwitch(): number {
    this.isSwitchingTrack = true;
    this.trackSwitchSeq += 1;
    // Bridge background audio session on iOS while next track URL is resolved asynchronously
    this.startIosKeepAlive();
    return this.trackSwitchSeq;
  }

  public endTrackSwitch(expectedSeq?: number): void {
    if (expectedSeq !== undefined && expectedSeq !== this.trackSwitchSeq) {
      return;
    }
    this.isSwitchingTrack = false;
    if (isDirectNativeAudioMode()) {
      this.pauseIosKeepAlive();
    }
  }

  /**
   * User Gesture Audio Priming: Unlocks both deck channels in iOS WebKit
   */
  public primeDecks(): void {
    try {
      if (typeof navigator !== 'undefined' && 'audioSession' in navigator) {
        try {
          (navigator as unknown as { audioSession: { type: string } }).audioSession.type = 'playback';
        } catch {}
      }

      this.ensureChannelsAttached();
      this.initIosKeepAliveBridge();

      // Unlock keep-alive audio element on first user gesture so it can bridge background track switches
      if (!this.isUnlocked && this.keepAliveAudio) {
        try {
          this.keepAliveAudio.volume = 0.001;
          const p = this.keepAliveAudio.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (isDirectNativeAudioMode()) {
                this.keepAliveAudio?.pause();
              }
            }).catch(() => {});
          }
        } catch {}
      }

      if (isDirectNativeAudioMode()) {
        if (!this.isSwitchingTrack) {
          this.pauseIosKeepAlive();
        }
        // Silently gesture-unlock secondary deck without AudioContext so iOS Native AutoMix overlap is never blocked
        if (!this.isUnlocked) {
          const SILENT_AUDIO = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
          if (!this.channelB.audio.src) {
            try {
              this.channelB.audio.src = SILENT_AUDIO;
              this.channelB.audio.play().then(() => {
                if (this.channelB.audio.src === SILENT_AUDIO) {
                  this.channelB.audio.pause();
                }
              }).catch(() => {});
            } catch {}
          }
        }
        this.isUnlocked = true;
        return;
      }

      this.initContext().catch(() => {});
      this.startIosKeepAlive();

      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }

      if (typeof document !== 'undefined') {
        const bridge = document.getElementById('aura-background-bridge');
        if (bridge) {
          try {
            (bridge as HTMLAudioElement).pause();
            bridge.remove();
          } catch {}
        }
      }

      if (this.isUnlocked) return;

      const SILENT_AUDIO = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
      if (!this.channelA.audio.src) {
        this.channelA.audio.src = SILENT_AUDIO;
        this.channelA.audio.volume = 1.0;
        this.channelA.audio.play().catch(() => {});
      }
      if (!this.channelB.audio.src) {
        this.channelB.audio.src = SILENT_AUDIO;
        this.channelB.audio.volume = 1.0;
        this.channelB.audio.play().catch(() => {});
      }

      this.isUnlocked = true;
    } catch {}
  }

  // --- Playback Controls ---

  public async playTrack(track: Track): Promise<boolean> {
    const switchSeq = this.beginTrackSwitch();
    await this.initContext();
    this.primeDecks();

    this.autoMix.cancelTransition(this.channelA, this.channelB);
    this.isAutoMixing = false;
    this.isPreparingTransition = false;
    this.autoMixTriggered = false;
    this.preloadTriggered = false;
    this.transitionIncomingDeck = null;
    this.hasCrossedMidpoint = false;

    if (!isCapacitorNative() && typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'playing';
    }

    const active = this.getActiveDeck();
    const inactive = this.getInactiveDeck();

    // Check if track is already preloaded and ready in inactive deck (Desktop / DSP / Android Direct mode)
    if ((!isDirectNativeAudioMode() || canAdjustElementVolume()) && inactive.track?.id === track.id && inactive.audio.src) {
      active.stop();
      active.setVolume(0);

      this.swapActiveDecks();
      const newActive = this.getActiveDeck();
      newActive.setVolume(this.masterGain ? 1.0 : this.masterVolume);
      this.applyAndHydratePreampGain(track, newActive);
      try {
        await newActive.play();
        if (switchSeq !== this.trackSwitchSeq) return true;
        this.notifyPlaybackState(true);
        this.timerWorker.start(100);
        this.startIosKeepAlive();
        this.purgeUnusedObjectUrls();
        this.endTrackSwitch(switchSeq);
        return true;
      } catch (err: any) {
        if (err?.name === 'AbortError' || switchSeq !== this.trackSwitchSeq) {
          this.endTrackSwitch(switchSeq);
          return true;
        }
        console.warn('[DJAudioEngine] Hot-swap play error, falling back:', err);
      }
    }

    // Direct playback path on current active deck (keep active channel continuous on iOS)
    if (!isDirectNativeAudioMode()) {
      inactive.stop();
      inactive.setVolume(0);
    }

    this.applyAndHydratePreampGain(track, active);

    try {
      const audioUrl = await this.resolveTrackUrl(track, active.name);
      if (switchSeq !== this.trackSwitchSeq) return true;
      active.loadTrackUrl(track, audioUrl, audioUrl.startsWith('blob:'));
      active.setVolume(this.masterGain ? 1.0 : this.masterVolume);

      await active.play();
      if (switchSeq !== this.trackSwitchSeq) return true;
      this.notifyPlaybackState(true);
      this.timerWorker.start(100);
      this.endTrackSwitch(switchSeq);
      return true;
    } catch (err: any) {
      if (err?.name === 'AbortError' || switchSeq !== this.trackSwitchSeq) {
        this.endTrackSwitch(switchSeq);
        return true;
      }
      console.warn('[DJAudioEngine] Playback error:', err);
      this.notifyPlaybackState(false);
      this.endTrackSwitch(switchSeq);
      return false;
    }
  }

  public async play(): Promise<boolean> {
    await this.initContext();
    this.primeDecks();
    const active = this.getActiveDeck();
    try {
      if (active.audio.error) {
        console.warn('[DJAudioEngine] Active deck audio encountered error, attempting recovery load...');
        active.audio.load();
      }
      await active.play();
      this.notifyPlaybackState(true);
      this.timerWorker.start(100);
      return true;
    } catch (err) {
      console.warn('[DJAudioEngine] Resume error:', err);
      this.notifyPlaybackState(false);
      return false;
    }
  }

  public pause(): void {
    this.getActiveDeck().pause();
    this.getInactiveDeck().pause();
    this.timerWorker.stop();
    this.pauseIosKeepAlive();
    if (typeof document !== 'undefined') {
      const bridge = document.getElementById('aura-background-bridge') as HTMLAudioElement;
      if (bridge && !bridge.paused) {
        bridge.pause();
      }
    }
    this.notifyPlaybackState(false);
  }

  public stop(): void {
    this.autoMix.cancelTransition(this.channelA, this.channelB);
    this.channelA.stop();
    this.channelB.stop();
    this.timerWorker.stop();
    if (typeof document !== 'undefined') {
      const bridge = document.getElementById('aura-background-bridge') as HTMLAudioElement;
      if (bridge && !bridge.paused) {
        bridge.pause();
      }
    }
    this.notifyPlaybackState(false);
  }

  public seek(seconds: number): void {
    this.getActiveDeck().seek(seconds);
  }

  public setVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    const effective = this.isDucked ? this.masterVolume * 0.25 : this.masterVolume;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(effective, this.ctx.currentTime);
    } else if (canAdjustElementVolume()) {
      this.getActiveDeck().audio.volume = effective;
    }
  }

  /**
   * Smoothly lowers playback volume during OS AudioFocus transient ducking (e.g. GPS turn-by-turn voice)
   * and restores full masterVolume when AudioFocus is regained.
   */
  public setDucking(ducked: boolean): void {
    if (this.isDucked === ducked) return;
    this.isDucked = ducked;
    const effective = ducked ? this.masterVolume * 0.25 : this.masterVolume;
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(effective, now, 0.08);
    } else if (canAdjustElementVolume()) {
      try {
        this.getActiveDeck().audio.volume = effective;
      } catch {}
    }
  }

  public fadeVolume(targetVol: number, durationSec: number): void {
    const clamped = Math.max(0.0001, Math.min(1, targetVol));
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(Math.max(0.0001, this.masterGain.gain.value), now);
      this.masterGain.gain.exponentialRampToValueAtTime(clamped, now + durationSec);
    }
  }

  public setPlaybackRate(rate: number): void {
    this.getActiveDeck().setPlaybackRate(rate);
  }

  // --- AutoMix & Preloading ---

  public setAutoMix(enabled: boolean, durationSec = 6.0): void {
    this.automixEnabled = enabled;
    this.automixDuration = durationSec;
  }

  public setAutoMixStyle(style: AutoMixStyle): void {
    this.automixStyle = style;
  }

  public isMixActive(): boolean {
    return this.isAutoMixing || this.isPreparingTransition;
  }

  public cancelActiveTransitions(immediateCut = true): void {
    this.autoMix.cancelTransition(this.channelA, this.channelB);
    this.isAutoMixing = false;
    this.isPreparingTransition = false;
    this.autoMixTriggered = false;
    this.preloadTriggered = false;
    this.transitionIncomingDeck = null;
    this.hasCrossedMidpoint = false;
    this.endTrackSwitch();

    if (immediateCut) {
      const active = this.getActiveDeck();
      const inactive = this.getInactiveDeck();
      active.setVolume(1.0);
      inactive.stop();
      inactive.setVolume(0);
    }

    if (this.callbacks.onAutoMixStateChange) {
      this.callbacks.onAutoMixStateChange(false, this.automixStyle);
    }
  }

  private async runNativeDirectOverlap(
    targetTrack: Track,
    outgoing: DeckChannel,
    incoming: DeckChannel,
    style: AutoMixStyle
  ): Promise<void> {
    this.isPreparingTransition = true;
    this.isAutoMixing = true;
    this.transitionIncomingDeck = incoming;
    this.hasCrossedMidpoint = false;
    this.callbacks.onAutoMixStateChange?.(true, style);

    try {
      if (!incoming.track || incoming.track.id !== targetTrack.id || !incoming.audio.src) {
        const audioUrl = await this.resolveTrackUrl(targetTrack, incoming.name);
        incoming.loadTrackUrl(targetTrack, audioUrl, audioUrl.startsWith('blob:'));
      }

      if (canAdjustElementVolume()) {
        incoming.audio.volume = 0;
      }

      // Briefly wait for incoming audio readiness so the handoff has zero gap
      if (incoming.audio.readyState < 2) {
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            incoming.audio.removeEventListener('canplay', finish);
            incoming.audio.removeEventListener('loadeddata', finish);
            incoming.audio.removeEventListener('error', finish);
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(finish, 3000);
          incoming.audio.addEventListener('canplay', finish, { once: true });
          incoming.audio.addEventListener('loadeddata', finish, { once: true });
          incoming.audio.addEventListener('error', finish, { once: true });
        });
      }

      await incoming.play();

      if (canAdjustElementVolume()) {
        // Android / Desktop Direct Native Equal-Power Crossfade via HTMLAudioElement.volume
        const fadeDurationMs = Math.max(1500, Math.min(4500, this.automixDuration * 1000));
        const baseVol = Math.max(0.05, Math.min(1, this.masterVolume));
        await new Promise<void>((resolve) => {
          const worker = createTimerWorker();
          const start = performance.now();
          let midpointSent = false;
          const tick = () => {
            if (!this.isAutoMixing) {
              worker.terminate();
              resolve();
              return;
            }
            const progress = Math.min(1, (performance.now() - start) / fadeDurationMs);
            const outVol = Math.cos(progress * 0.5 * Math.PI) * baseVol;
            const inVol = Math.sin(progress * 0.5 * Math.PI) * baseVol;
            try {
              outgoing.audio.volume = Math.max(0, Math.min(1, outVol));
              incoming.audio.volume = Math.max(0, Math.min(1, inVol));
            } catch {}
            if (!midpointSent && progress >= 0.5) {
              midpointSent = true;
              this.hasCrossedMidpoint = true;
              if (this.callbacks.onMidpointReached && incoming.track) {
                this.callbacks.onMidpointReached(incoming.track);
              }
            }
            if (progress >= 1) {
              worker.terminate();
              resolve();
            }
          };
          worker.onTick(tick);
          tick();
          worker.start(40);
        });
        try {
          incoming.audio.volume = baseVol;
        } catch {}
      } else {
        this.hasCrossedMidpoint = true;
        if (this.callbacks.onMidpointReached && incoming.track) {
          this.callbacks.onMidpointReached(incoming.track);
        }
        // Brief native beat-overlap window on iOS where audio.volume is hardware-locked
        await new Promise<void>((resolve) => setTimeout(resolve, 900));
      }

      outgoing.stop();
      if (canAdjustElementVolume()) {
        try {
          outgoing.audio.volume = this.masterVolume;
        } catch {}
      }
      this.swapActiveDecks();
      this.isAutoMixing = false;
      this.isPreparingTransition = false;
      this.autoMixTriggered = false;
      this.preloadTriggered = false;
      this.transitionIncomingDeck = null;
      this.hasCrossedMidpoint = false;
      this.endTrackSwitch();

      if (this.callbacks.onTransitionComplete && incoming.track) {
        this.callbacks.onTransitionComplete(incoming.track);
      }
      this.callbacks.onAutoMixStateChange?.(false, style);
    } catch (err) {
      console.warn('[DJAudioEngine] Native direct overlap notice, falling back to direct play:', err);
      this.cancelActiveTransitions(true);
      await this.playTrack(targetTrack);
    }
  }

  public async transitionTo(targetTrack: Track, style: AutoMixStyle = this.automixStyle, durationSec = this.automixDuration): Promise<void> {
    if (this.isAutoMixing || this.isPreparingTransition) return;

    const outgoing = this.getActiveDeck();
    const incoming = this.getInactiveDeck();

    if (isDirectNativeAudioMode()) {
      await this.runNativeDirectOverlap(targetTrack, outgoing, incoming, style);
      return;
    }

    await this.initContext();
    if (!this.ctx) {
      await this.playTrack(targetTrack);
      return;
    }

    this.isPreparingTransition = true;
    this.transitionIncomingDeck = incoming;
    this.hasCrossedMidpoint = false;

    try {
      // Prepare incoming deck
      this.applyAndHydratePreampGain(targetTrack, incoming);

      if (!incoming.track || incoming.track.id !== targetTrack.id || !incoming.audio.src) {
        const audioUrl = await this.resolveTrackUrl(targetTrack, incoming.name);
        incoming.loadTrackUrl(targetTrack, audioUrl, audioUrl.startsWith('blob:'));
      }

      this.isAutoMixing = true;
      this.isPreparingTransition = false;
      if (!isCapacitorNative() && typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }
      if (this.callbacks.onAutoMixStateChange) {
        this.callbacks.onAutoMixStateChange(true, style);
      }

      let midpointFired = false;
      await this.autoMix.executeTransition(
        outgoing,
        incoming,
        style,
        durationSec,
        this.ctx,
        (progress) => {
          if (!isCapacitorNative() && typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
            navigator.mediaSession.playbackState = 'playing';
          }
          if (!midpointFired && progress >= 0.5 && this.callbacks.onMidpointReached && incoming.track) {
            midpointFired = true;
            this.hasCrossedMidpoint = true;
            this.callbacks.onMidpointReached(incoming.track);
          }
        },
        this.auraDspNode?.input || this.ctx.destination
      );

      // Swap active pointer to incoming deck & clear switching flags cleanly
      this.swapActiveDecks();
      this.isAutoMixing = false;
      this.isPreparingTransition = false;
      this.autoMixTriggered = false;
      this.preloadTriggered = false;
      this.transitionIncomingDeck = null;
      this.hasCrossedMidpoint = false;
      this.endTrackSwitch();

      if (this.callbacks.onTransitionComplete && incoming.track) {
        this.callbacks.onTransitionComplete(incoming.track);
      }
      if (this.callbacks.onAutoMixStateChange) {
        this.callbacks.onAutoMixStateChange(false, style);
      }
    } catch (err) {
      console.warn('[DJAudioEngine] Transition error, performing clean cut:', err);
      this.cancelActiveTransitions(true);
      await this.playTrack(targetTrack);
    }
  }

  /**
   * Preload Next Track (Zero-Delay Next-Track Preloading)
   * - If next track is in Dexie offline, no network request is made.
   * - In Desktop / Dual-Deck mode: silenty preloads into idle deck channel (preload='auto').
   * - In iOS Direct Native Mode: never activates Deck B or AudioContext; performs lightweight connection warmup only.
   */
  public async preloadNextTrack(track: Track): Promise<void> {
    if (!track || this.isAutoMixing || this.isPreparingTransition) return;

    // 1. If stored offline in Dexie, no network request needed
    try {
      const localBlob = await getAudioFileFromStorage(track.id);
      if (localBlob) {
        if (!isDirectNativeAudioMode() || this.automixEnabled) {
          const idleDeck = this.getInactiveDeck();
          if (idleDeck.track?.id === track.id && idleDeck.audio.src) return;
          const url = this.createManagedAudioUrl(localBlob, idleDeck.name);
          idleDeck.audio.preload = 'auto';
          idleDeck.loadTrackUrl(track, url, true);
          if (!isDirectNativeAudioMode()) {
            idleDeck.setVolume(0);
          }
        }
        return;
      }
    } catch {}

    // 2. Cloud Track (Hugging Face / Remote):
    // If iOS Direct Native Mode has AutoMix OFF, warm connection via HEAD without touching Deck B.
    if (isDirectNativeAudioMode() && !this.automixEnabled) {
      if (track.audioUrl && track.audioUrl.startsWith('http')) {
        try {
          fetch(track.audioUrl, { method: 'HEAD', mode: 'no-cors' }).catch(() => {});
        } catch {}
      }
      return;
    }

    // Dual-Deck Preload -> Silently preload into idle deck channel (no AudioContext needed in iOS Native Mode)
    const idleDeck = this.getInactiveDeck();
    if (idleDeck.track?.id === track.id && idleDeck.audio.src) {
      return;
    }

    try {
      const url = await this.resolveTrackUrl(track, idleDeck.name);
      if (url && !this.isAutoMixing && !this.isPreparingTransition) {
        idleDeck.audio.preload = 'auto';
        idleDeck.loadTrackUrl(track, url, url.startsWith('blob:'));
        if (!isDirectNativeAudioMode()) {
          idleDeck.setVolume(0);
        }
      }
    } catch (err) {
      console.warn('[DJAudioEngine] Preload notice:', err);
    }
  }

  /**
   * Immediately cancel any active preloading when user reorders queue or skips
   */
  public cancelPreload(): void {
    this.preloadTriggered = false;
    if (!isDirectNativeAudioMode()) {
      const idleDeck = this.getInactiveDeck();
      if (idleDeck && idleDeck.audio && idleDeck.audio.src) {
        try {
          idleDeck.stop();
          idleDeck.audio.src = '';
          idleDeck.audio.removeAttribute('src');
          idleDeck.track = null;
        } catch {}
      }
    }
  }

  // --- DSP & Effects Controls ---

  public setEqGains(gains: [number, number, number, number, number]): void {
    this.effects.setEqGains(gains);
  }

  public setBassBoost(dbGain: number): void {
    this.effects.setBassBoost(dbGain);
  }

  public setAnalogWarmth(percent: number): void {
    if (this.auraDspNode) {
      this.auraDspNode.setParams({ tubeDrive: percent / 100.0 });
    }
    this.effects.setAnalogWarmth(percent);
  }

  public setKaraokeMode(enabled: boolean, level: number = 0.85): void {
    this.isKaraokeEnabled = enabled;
    this.currentKaraokeLevel = level;
    if (this.auraDspNode) {
      this.auraDspNode.setParams({ vocalCut: enabled ? level : 0.0 });
    }
    if (this.vocalAttenuator) {
      this.vocalAttenuator.setLevel(level);
      this.vocalAttenuator.setEnabled(enabled);
    }
    this.effects.setKaraokeMode(enabled);
  }

  public setKaraokeLevel(level: number): void {
    this.currentKaraokeLevel = level;
    if (this.auraDspNode) {
      this.auraDspNode.setParams({ vocalCut: this.isKaraokeEnabled ? level : 0.0 });
    }
    if (this.vocalAttenuator) {
      this.vocalAttenuator.setLevel(level);
    }
  }

  public async triggerVinylBrake(durationSec = 0.75): Promise<void> {
    await this.getActiveDeck().triggerVinylBrake(durationSec);
  }

  public setLoopRoll(roll: null | '1/4' | '1/2' | '1'): void {
    const bpm = this.getActiveTrack()?.bpm || 120;
    this.getActiveDeck().setLoopRoll(roll, bpm);
  }

  public toggle8DSpatial(): void {
    if (this.currentSpatialMode === '8d') {
      this.setSpatialMode('off');
    } else {
      this.setSpatialMode('8d');
    }
  }

  public setSpatialMode(mode: SpatialMode): void {
    this.currentSpatialMode = mode;
    if (this.spatialEngine) {
      this.spatialEngine.setMode(mode);
    }
  }

  public getSpatialMode(): SpatialMode {
    return this.currentSpatialMode;
  }

  public setSpatialAudio(enabled: boolean): void {
    this.setSpatialMode(enabled ? 'concert' : 'off');
  }

  public setReverbSpace(space: ReverbSpace): void {
    this.effects.setReverbSpace(space);
    if (space === 'off') {
      this.setSpatialMode('off');
    } else if (space === 'arena') {
      this.setSpatialMode('concert');
    } else if (space === 'studio') {
      this.setSpatialMode('studio');
    } else if (space === 'vinyl_lounge') {
      this.setSpatialMode('club');
    }
  }

  public setLoudnessNormalization(enabled: boolean): void {
    this.normalizer.setEnabled(enabled);
    const active = this.getActiveDeck();
    if (active.track) {
      active.setPreampGain(this.normalizer.computeLinearGain(active.track));
    }
  }

  public refreshPreampForTrack(trackId: string, lufs: number): void {
    const active = this.getActiveDeck();
    if (active.track?.id === trackId) {
      active.track = { ...active.track, lufs };
      active.setPreampGain(this.normalizer.computeLinearGain(active.track));
    }
  }

  private applyAndHydratePreampGain(track: Track, deck: DeckChannel): void {
    deck.setPreampGain(this.normalizer.computeLinearGain(track));
    const buffered = SmartAudioBufferPool.getInstance().get(track.id);
    scheduleBackgroundAnalysis(track, buffered, (metrics) => {
      if (deck.track?.id === track.id) {
        deck.track = {
          ...deck.track,
          bpm: deck.track.bpm ?? metrics.bpm,
          key: deck.track.key ?? metrics.camelotKey,
          camelotKey: deck.track.camelotKey ?? metrics.camelotKey,
          keyLabel: deck.track.keyLabel ?? metrics.keyLabel,
          lufs: deck.track.lufs ?? metrics.lufs,
        };
        deck.setPreampGain(this.normalizer.computeLinearGain(deck.track));
      }
      this.callbacks.onAcousticMetricsResolved?.(track.id, metrics);
    });
  }

  public setHapticFeedback(enabled: boolean): void {
    this.haptics.setEnabled(enabled);
  }

  public triggerHaptic(durationMs = 15): void {
    this.haptics.triggerManualTap(durationMs);
  }

  public getVisualizerData(dataArray: Uint8Array): void {
    if (this.analyser) {
      this.analyser.getByteFrequencyData(dataArray as any);
    } else {
      dataArray.fill(0);
    }
  }

  // --- Soundboard Effects ---

  public playDJSound(effect: 'scratch' | 'airhorn' | 'echo_drop' | 'laser' | 'cheer'): void {
    if (!this.ctx) {
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        this.ctx = new AudioCtx();
      } catch {
        return;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    const now = this.ctx.currentTime;
    const dest = this.masterGain || this.ctx.destination;

    switch (effect) {
      case 'scratch': {
        const bufferSize = Math.floor(this.ctx.sampleRate * 0.38);
        const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
          data[i] = (Math.random() * 2 - 1) * Math.sin((i / bufferSize) * Math.PI * 10);
        }
        const noise = this.ctx.createBufferSource();
        noise.buffer = buffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.setValueAtTime(4.2, now);
        filter.frequency.setValueAtTime(500, now);
        filter.frequency.linearRampToValueAtTime(2400, now + 0.12);
        filter.frequency.linearRampToValueAtTime(350, now + 0.32);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.75, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.38);

        noise.connect(filter);
        filter.connect(gain);
        gain.connect(dest);
        noise.start(now);
        break;
      }

      case 'airhorn': {
        const notes = [698.46, 830.61, 1046.50];
        const bursts = [0, 0.15, 0.30];

        bursts.forEach((burstTime) => {
          notes.forEach((freq) => {
            const osc = this.ctx!.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(freq, now + burstTime);
            osc.frequency.exponentialRampToValueAtTime(freq * 0.95, now + burstTime + 0.13);

            const gain = this.ctx!.createGain();
            gain.gain.setValueAtTime(0, now + burstTime);
            gain.gain.linearRampToValueAtTime(0.20, now + burstTime + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, now + burstTime + 0.14);

            osc.connect(gain);
            gain.connect(dest);
            osc.start(now + burstTime);
            osc.stop(now + burstTime + 0.15);
          });
        });
        break;
      }

      case 'echo_drop': {
        const sub = this.ctx.createOscillator();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(130, now);
        sub.frequency.exponentialRampToValueAtTime(36, now + 0.45);

        const subGain = this.ctx.createGain();
        subGain.gain.setValueAtTime(0.9, now);
        subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);

        sub.connect(subGain);
        subGain.connect(dest);
        sub.start(now);
        sub.stop(now + 0.7);
        break;
      }

      case 'laser': {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(130, now);
        osc.frequency.exponentialRampToValueAtTime(2800, now + 0.28);
        osc.frequency.exponentialRampToValueAtTime(75, now + 0.52);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.55, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.52);

        osc.connect(gain);
        gain.connect(dest);
        osc.start(now);
        osc.stop(now + 0.52);
        break;
      }

      case 'cheer': {
        const bufferSize = Math.floor(this.ctx.sampleRate * 1.5);
        const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
          data[i] = Math.random() * 2 - 1;
        }
        const noise = this.ctx.createBufferSource();
        noise.buffer = buffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1200, now);
        filter.Q.setValueAtTime(1.5, now);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.01, now);
        gain.gain.linearRampToValueAtTime(0.4, now + 0.2);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 1.5);

        noise.connect(filter);
        filter.connect(gain);
        gain.connect(dest);
        noise.start(now);
        break;
      }
    }
  }

  // --- Getters & Queries ---

  public getActiveDeck(): DeckChannel {
    return this.activeChannelName === 'A' ? this.channelA : this.channelB;
  }

  public getInactiveDeck(): DeckChannel {
    return this.activeChannelName === 'A' ? this.channelB : this.channelA;
  }

  public getActiveChannelName(): DeckChannelName {
    return this.activeChannelName;
  }

  public getActiveAudio(): HTMLAudioElement {
    return this.getActiveDeck().audio;
  }

  public getActiveTrack(): Track | null {
    return this.getActiveDeck().track;
  }

  public getCurrentTime(): number {
    return this.getDisplayDeck().getCurrentTime();
  }

  public getDuration(): number {
    return this.getDisplayDeck().getDuration();
  }

  public isPlaying(): boolean {
    return this.getActiveDeck().isPlaying();
  }

  public getAudioContext(): AudioContext | null {
    return this.ctx;
  }

  public getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  public syncPlaybackState(): { isPlaying: boolean; currentTime: number; duration: number } {
    const active = this.getActiveDeck();
    return {
      isPlaying: active.isPlaying(),
      currentTime: active.getCurrentTime(),
      duration: active.getDuration(),
    };
  }

  public setCallbacks(callbacks: DJEngineCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  // --- Internal Helpers ---

  private swapActiveDecks(): void {
    this.activeChannelName = this.activeChannelName === 'A' ? 'B' : 'A';
  }

  private notifyPlaybackState(isPlaying: boolean): void {
    if (this.callbacks.onPlaybackStateChange) {
      try {
        this.callbacks.onPlaybackStateChange(isPlaying);
      } catch {}
    }
  }

  private notifyBufferingState(isBuffering: boolean): void {
    if (this.callbacks.onBufferingStateChange) {
      this.callbacks.onBufferingStateChange(isBuffering);
    }
  }

  private setupAudioListeners(channel: DeckChannel): void {
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    let stalledAtTime = -1;
    let prematureRecoveryTrackId: string | null = null;
    let prematureRecoveryCount = 0;
    let lastRecoveryAtTime = -1;
    const clearStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      stalledAtTime = -1;
    };

    channel.audio.addEventListener('ended', () => {
      clearStallTimer();
      const src = channel.audio.src || '';
      const isSilentBridge = !channel.track || !src || src.startsWith('data:audio/wav');
      const isStaleSrc = Boolean(channel.lastLoadedSrc && src && src !== channel.lastLoadedSrc);
      const cur = channel.getCurrentTime();
      const mediaDur = channel.audio.duration;
      const knownDur = channel.track?.duration || 0;
      const dur = channel.getDuration();

      if (
        this.activeChannelName === channel.name &&
        !this.isAutoMixing &&
        !this.isSwitchingTrack &&
        !isSilentBridge &&
        !isStaleSrc &&
        isFinite(dur) &&
        dur > 0
      ) {
        // Guard against premature mid-song 'ended' events caused by early HTTP EOF,
        // range chunk drops, or a truncated cached blob. Recover the SAME track instead of skipping!
        const trackId = channel.track?.id || null;
        if (prematureRecoveryTrackId !== trackId) {
          prematureRecoveryTrackId = trackId;
          prematureRecoveryCount = 0;
          lastRecoveryAtTime = -1;
        }

        const endedBeforeMediaDuration =
          isFinite(mediaDur) && mediaDur >= 25 && cur < mediaDur - 6;
        const endedBeforeKnownDuration =
          !channel.track?.isPreview &&
          knownDur >= 45 &&
          cur > 0.25 &&
          cur < knownDur * 0.78 &&
          cur < knownDur - 12;

        if ((endedBeforeMediaDuration || endedBeforeKnownDuration) && prematureRecoveryCount < 2) {
          prematureRecoveryCount += 1;
          lastRecoveryAtTime = cur;
          console.warn(
            `[DJAudioEngine] Premature 'ended' at ${cur.toFixed(1)}s (mediaDur=${isFinite(mediaDur) ? mediaDur.toFixed(1) : 'NaN'}s, knownDur=${knownDur}s) for "${channel.track?.title}". Recovering same track (${prematureRecoveryCount}/2) instead of skipping.`
          );
          if (this.callbacks.onNetworkStalled) {
            this.callbacks.onNetworkStalled(channel.track, cur);
            return;
          }
        }

        // Synchronously hold iOS CoreAudio session open before async nextTrack resolution
        if (isIOSDevice()) {
          this.startIosKeepAlive();
        }
        this.beginTrackSwitch();
        if (this.callbacks.onTrackEnded) {
          this.callbacks.onTrackEnded();
        }
      }
    });

    channel.audio.addEventListener('play', () => {
      if (this.activeChannelName === channel.name) {
        this.notifyBufferingState(false);
        this.notifyPlaybackState(true);
      }
    });

    channel.audio.addEventListener('pause', () => {
      clearStallTimer();
      if (this.activeChannelName === channel.name && !this.isAutoMixing && !this.isSwitchingTrack) {
        this.notifyBufferingState(false);
        this.notifyPlaybackState(false);
      }
    });

    channel.audio.addEventListener('waiting', () => {
      if (this.activeChannelName === channel.name) {
        this.notifyBufferingState(true);
      }
    });

    channel.audio.addEventListener('stalled', () => {
      // Chromium/Android WebView fires 'stalled' whenever HTTP Range chunk downloads pause even while
      // the audio buffer is actively playing. Only arm a stall recovery timer when playback truly stops advancing.
      if (this.activeChannelName === channel.name && !channel.audio.paused && !channel.audio.ended) {
        if (channel.audio.readyState >= 3) {
          return;
        }
        stalledAtTime = channel.getCurrentTime();
        if (!stallTimer) {
          stallTimer = setTimeout(() => {
            stallTimer = null;
            const nowTime = channel.getCurrentTime();
            const isActuallyFrozen =
              this.activeChannelName === channel.name &&
              !channel.audio.paused &&
              !channel.audio.ended &&
              channel.audio.readyState < 3 &&
              stalledAtTime >= 0 &&
              Math.abs(nowTime - stalledAtTime) < 0.25;

            if (isActuallyFrozen) {
              console.warn(`[DJAudioEngine] Stream truly frozen for >12s on ${channel.name} at ${nowTime.toFixed(1)}s`);
              if (this.callbacks.onNetworkStalled) {
                this.callbacks.onNetworkStalled(channel.track, nowTime);
              } else if (this.callbacks.onTrackError) {
                this.callbacks.onTrackError(channel.track, new Error('MEDIA_STALL_TIMEOUT'));
              }
            }
            stalledAtTime = -1;
          }, 12000);
        }
      }
    });

    channel.audio.addEventListener('canplay', () => {
      clearStallTimer();
      if (this.activeChannelName === channel.name) {
        this.notifyBufferingState(false);
      }
    });

    channel.audio.addEventListener('playing', () => {
      clearStallTimer();
      if (this.activeChannelName === channel.name) {
        this.notifyBufferingState(false);
        this.notifyPlaybackState(true);
      }
    });

    // Native timeupdate & loadedmetadata ensure background progress, MediaSession position,
    // and next-track preloading keep firing even when JS timers are throttled by the OS.
    channel.audio.addEventListener('timeupdate', () => {
      // Reset premature-end recovery counter once playback moves cleanly past the recovery point
      if (
        prematureRecoveryCount > 0 &&
        lastRecoveryAtTime >= 0 &&
        channel.getCurrentTime() > lastRecoveryAtTime + 15
      ) {
        prematureRecoveryCount = 0;
        lastRecoveryAtTime = -1;
      }
      // If playback clock is advancing, clear any false-positive HTTP range stall timer immediately
      if (stallTimer && stalledAtTime >= 0 && Math.abs(channel.getCurrentTime() - stalledAtTime) > 0.25) {
        clearStallTimer();
        if (this.activeChannelName === channel.name) {
          this.notifyBufferingState(false);
        }
      }
      const displayDeck = this.getDisplayDeck();
      if (displayDeck.name !== channel.name && this.activeChannelName !== channel.name) return;

      if (displayDeck.name === channel.name) {
        const dCur = displayDeck.getCurrentTime();
        const dDur = displayDeck.getDuration();
        if (isFinite(dCur) && isFinite(dDur) && dDur > 0) {
          const now = performance.now();
          if (now - this.lastTimeUpdate >= 250) {
            this.lastTimeUpdate = now;
            this.callbacks.onTimeUpdate?.(dCur, dDur);
          }
        }
      }

      if (this.activeChannelName === channel.name) {
        const cur = channel.getCurrentTime();
        const dur = channel.getDuration();
        if (isFinite(cur) && isFinite(dur) && dur > 0) {
          this.evaluateProgressThresholds(channel, cur, dur);
        }
      }
    });

    channel.audio.addEventListener('loadedmetadata', () => {
      if (this.activeChannelName !== channel.name) return;
      const cur = channel.getCurrentTime();
      const dur = channel.getDuration();
      if (isFinite(dur) && dur > 0) {
        this.callbacks.onTimeUpdate?.(cur, dur);
      }
    });

    channel.audio.addEventListener('error', (e) => {
      clearStallTimer();
      const src = channel.audio.src || '';
      const isSilentBridge = !channel.track || !src || src.startsWith('data:audio/wav');
      if (isSilentBridge) return;
      // Suppress transient errors while playTrack() is actively switching/retrying CORS or fallback sources
      if (this.isSwitchingTrack) return;
      if (channel.lastLoadedSrc && src !== channel.lastLoadedSrc) return;
      const audioErr = channel.audio.error;
      console.warn(`[DJAudioEngine] DeckChannel ${channel.name} audio error:`, audioErr, e);
      if (this.activeChannelName === channel.name) {
        this.notifyBufferingState(false);
        if (this.callbacks.onTrackError) {
          this.callbacks.onTrackError(channel.track, audioErr || new Error('Audio playback error'));
        }
      }
    });
  }

  public updateMobileDspMode(enabled: boolean): void {
    setMobileDspEnabled(enabled);
    if (isDirectNativeAudioMode()) {
      this.pauseIosKeepAlive();
      if (this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
      this.channelA.detachAudioGraph();
      this.channelB.detachAudioGraph();
      this.setupAudioListeners(this.channelA);
      this.setupAudioListeners(this.channelB);
      this.ensureChannelsAttached();
      this.masterGain = null;
      this.analyser = null;
      this.ctx = null;
    } else {
      this.initContext().then(() => {
        if (this.ctx && this.auraDspNode) {
          this.channelA.bindAudioGraph(this.ctx, this.auraDspNode.input);
          this.channelB.bindAudioGraph(this.ctx, this.auraDspNode.input);
        }
      }).catch(() => {});
    }
  }

  public updateIosDspMode(enabled: boolean): void {
    this.updateMobileDspMode(enabled);
  }

  private getDisplayDeck(): DeckChannel {
    if (this.isAutoMixing && this.hasCrossedMidpoint && this.transitionIncomingDeck) {
      return this.transitionIncomingDeck;
    }
    return this.getActiveDeck();
  }

  private evaluateProgressThresholds(active: DeckChannel, cur: number, dur: number): void {
    if (this.isSwitchingTrack || this.isAutoMixing || this.isPreparingTransition) return;
    if (active.audio.paused || active.audio.ended || active.audio.readyState < 2) return;

    const remaining = dur - cur;
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    const preloadThreshold = dur > 35 ? 22.0 : Math.max(6.0, dur * 0.45);

    if (
      !this.preloadTriggered &&
      active.track &&
      cur >= 2.0 &&
      remaining <= preloadThreshold &&
      isOnline
    ) {
      this.preloadTriggered = true;
      if (this.callbacks.onPreloadNeeded) {
        this.callbacks.onPreloadNeeded(active.track);
      }
    }

    if (!this.automixEnabled || this.autoMixTriggered || cur < 10.0) {
      return;
    }

    // Use real decoded HTMLAudioElement duration (never trigger AutoMix on partial metadata or first half of a track)
    const mediaDur = active.audio.duration;
    if (!isFinite(mediaDur) || mediaDur < 20.0) {
      return;
    }
    const knownDuration = active.track?.duration || 0;
    if (knownDuration > 45 && mediaDur < knownDuration * 0.72) {
      return;
    }
    if (cur < mediaDur * 0.55) {
      return;
    }

    const realRemaining = mediaDur - cur;
    const effectiveCrossfade = Math.min(this.automixDuration, Math.max(2.0, mediaDur * 0.22));
    const isDirectNative = isDirectNativeAudioMode();
    const cueLead = mediaDur > effectiveCrossfade + 12 ? Math.min(2.0, Math.max(0.8, effectiveCrossfade * 0.3)) : 0;
    const triggerWindow = isDirectNative
      ? (canAdjustElementVolume()
          ? Math.min(4.5, Math.max(1.5, effectiveCrossfade))
          : Math.min(1.5, Math.max(0.75, effectiveCrossfade * 0.25)))
      : Math.min(effectiveCrossfade + cueLead, mediaDur * 0.35);

    if (realRemaining <= triggerWindow && realRemaining > 0.35) {
      this.autoMixTriggered = true;
      if (this.callbacks.onAutoMixNeeded) {
        this.callbacks.onAutoMixNeeded(this.automixStyle, effectiveCrossfade);
      }
    }
  }

  private setupTimerLoop(): void {
    this.timerWorker.onTick(() => {
      const displayDeck = this.getDisplayDeck();
      const dCur = displayDeck.getCurrentTime();
      const dDur = displayDeck.getDuration();

      if (isFinite(dCur) && isFinite(dDur) && dDur > 0) {
        const now = performance.now();
        if (now - this.lastTimeUpdate >= 250) {
          this.lastTimeUpdate = now;
          if (this.callbacks.onTimeUpdate) {
            this.callbacks.onTimeUpdate(dCur, dDur);
          }
        }
      }

      const active = this.getActiveDeck();
      const cur = active.getCurrentTime();
      const dur = active.getDuration();
      if (isFinite(cur) && isFinite(dur) && dur > 0) {
        this.evaluateProgressThresholds(active, cur, dur);
      }

      // Haptics loop
      if (this.analyser && this.ctx && this.isPlaying()) {
        this.haptics.processFrame(this.analyser, this.ctx.sampleRate);
      }
    });
  }

  private setupDeviceChangeHandler(): void {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
    navigator.mediaDevices.addEventListener('devicechange', () => {
      // Smoothly recover AudioContext if a Bluetooth car receiver connects/disconnects mid-playback
      if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx as any).state === 'interrupted') && this.isPlaying()) {
        this.ctx.resume().catch(() => {});
      }
    });
  }

  private setupVisibilityAndResumeHandlers(): void {
    if (typeof window === 'undefined') return;

    const handleResume = () => {
      if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx as any).state === 'interrupted') && this.isPlaying()) {
        this.ctx.resume().catch(() => {});
      }
      if (this.isPlaying()) {
        this.startIosKeepAlive();
      }
    };

    window.addEventListener('focus', handleResume);
    window.addEventListener('pageshow', handleResume);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          handleResume();
        } else if (document.visibilityState === 'hidden') {
          if (this.isPlaying()) {
            this.startIosKeepAlive();
            if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx as any).state === 'interrupted')) {
              this.ctx.resume().catch(() => {});
            }
          }
        }
      });
    }
  }

  private async resolveTrackUrl(track: Track, deck: 'A' | 'B' | 'default' = 'default'): Promise<string> {
    // 1. Direct in-memory Blob
    if (track.blob) return this.createManagedAudioUrl(track.blob, deck);

    // 2. Stored offline Blob from AuraWaveOfflineDB / OPFS / Dexie (always prefer live local copy over stale blob URLs!)
    try {
      const offlineRecord = await getOfflineTrack(track.id);
      if (offlineRecord && offlineRecord.audioBlob && offlineRecord.audioBlob.size > 0) {
        return this.createManagedAudioUrl(offlineRecord.audioBlob, deck);
      }
      if (track.trackNumber) {
        const catRecord = await getOfflineTrack(`track_catalog_${track.trackNumber}`);
        if (catRecord && catRecord.audioBlob && catRecord.audioBlob.size > 0) {
          return this.createManagedAudioUrl(catRecord.audioBlob, deck);
        }
      }
    } catch {}

    try {
      let storedBlob = await getAudioFileFromStorage(track.id);
      if (!storedBlob && track.trackNumber) {
        storedBlob = await getAudioFileFromStorage(`track_catalog_${track.trackNumber}`);
      }
      if (storedBlob) {
        return this.createManagedAudioUrl(storedBlob, deck);
      }
    } catch {}

    // 3. Only reuse a blob: URL if it is still managed/alive in memory (prevents revoked blob: ERR_FILE_NOT_FOUND skips)
    if (track.audioUrl && track.audioUrl.startsWith('blob:') && this.managedAudioObjectUrls.has(track.audioUrl)) {
      return track.audioUrl;
    }

    const isLocalHost = isDevLocalServer();

    // 4. Local songs folder path (ONLY on Vite localhost dev server where files are mounted)
    if (isLocalHost && track.audioUrl && track.audioUrl.startsWith('/songs/')) {
      return track.audioUrl;
    }

    // 5. Direct Cloud URL or valid HTTP stream (INSTANT PLAYBACK - bypasses slow external search!)
    if (track.audioUrl && (track.audioUrl.startsWith('http://') || track.audioUrl.startsWith('https://')) && !track.audioUrl.startsWith('/api/stream')) {
      return track.audioUrl;
    }

    // 6. Online stream resolver fallback (SoundCloud / Archive.org)
    const stream = await resolvePlayableStream(track);
    if (stream) return stream;
    if (track.audioUrl && !track.audioUrl.startsWith('/songs/') && !track.audioUrl.startsWith('blob:')) return track.audioUrl;
    return '';
  }
}
