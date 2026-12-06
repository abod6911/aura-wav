import { Track } from '../../types';
import { DeckChannelName } from './types';
import { isDirectNativeAudioMode } from './deviceAudioPolicy';
import { normalizeStreamUrl } from '../../utils/urlUtils';

/**
 * DeckChannel: Encapsulates AudioNode graphs and playback mechanisms
 * for an independent DJ deck (Channel A or Channel B).
 * 
 * Features:
 * - Dual playback paths: HTMLAudioElement (standard/streaming) & AudioBufferSourceNode (zero-latency preloaded)
 * - Strict .disconnect() node disposal pipeline preventing audio memory leaks
 * - Built-in Preamp Gain (ReplayGain / LUFS normalization)
 * - Channel Fader Gain (Equal-power crossfade & volume)
 * - DJ Filter Sweep BiquadFilterNode
 * - Stereo Panner
 */
export class DeckChannel {
  public readonly name: DeckChannelName;
  public audio: HTMLAudioElement;
  public track: Track | null = null;
  public objectUrl: string | null = null;
  public lastLoadedSrc = '';
  public decodedBuffer: AudioBuffer | null = null;
  public isPreloaded = false;

  private ctx: AudioContext | null = null;
  private destination: AudioNode | null = null;

  // Audio Graph Nodes
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private bufferSourceNode: AudioBufferSourceNode | null = null;
  private preampGainNode: GainNode | null = null;
  private channelGainNode: GainNode | null = null;
  private filterNode: BiquadFilterNode | null = null;
  private bassFilterNode: BiquadFilterNode | null = null;
  private pannerNode: StereoPannerNode | null = null;

  // State
  private volumeLevel = 1.0;
  private isBufferPlayback = false;
  private bufferStartTime = 0;
  private bufferOffset = 0;
  private isBufferPlaying = false;

  // DJ Performance FX State
  private loopRollTimer: any = null;
  private isVinylBraking = false;

  // Lazy HLS.js instance for full-length SoundCloud AAC HLS streams
  private hlsInstance: any = null;
  private hlsReadyPromise: Promise<void> | null = null;
  private hlsLoadSeq = 0;

  constructor(name: DeckChannelName) {
    this.name = name;
    this.audio = this.createConfiguredAudioElement();
  }

  private createConfiguredAudioElement(): HTMLAudioElement {
    const audio = new Audio();
    audio.preload = 'auto';

    // Only apply anonymous crossOrigin in DSP mode (Desktop, or Mobile with DSP enabled).
    // In Direct Native Audio Mode, omit crossOrigin to avoid CDN redirect and playback blocks.
    if (!isDirectNativeAudioMode()) {
      audio.crossOrigin = 'anonymous';
    } else {
      audio.removeAttribute('crossOrigin');
    }

    // Optimize mobile audio element behavior & bit-perfect pitch preservation
    audio.preservesPitch = true;
    (audio as any).mozPreservesPitch = true;
    (audio as any).webkitPreservesPitch = true;
    (audio as any).playsInline = true;
    (audio as any).webkitPlaysInline = true;
    try {
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
    } catch {}
    return audio;
  }

  /**
   * Detaches Web Audio MediaElementAudioSourceNode by disposing nodes and provisioning
   * a fresh native HTMLAudioElement (required by Web Audio spec once bound).
   */
  public detachAudioGraph(): HTMLAudioElement {
    const wasTrack = this.track;
    this.destroyHls();
    try {
      this.audio.pause();
      this.audio.src = '';
      if (this.audio.parentNode) {
        this.audio.parentNode.removeChild(this.audio);
      }
    } catch {}
    this.disposeNodes();
    this.ctx = null;
    this.destination = null;
    this.audio = this.createConfiguredAudioElement();
    this.track = wasTrack;
    return this.audio;
  }

  /**
   * Bind the channel's AudioNode graph to the shared AudioContext and master input bus
   */
  public bindAudioGraph(ctx: AudioContext, destination: AudioNode): void {
    // In iOS Direct Native Audio Mode, strictly do NOT attach createMediaElementSource.
    // Streaming directly through native <audio> keeps background & lockscreen playback 100% stable.
    if (isDirectNativeAudioMode()) {
      return;
    }

    if (this.ctx === ctx && this.channelGainNode) {
      return; // Already initialized on this context
    }

    this.disposeNodes();
    this.ctx = ctx;
    this.destination = destination;

    try {
      // 1. Preamp Gain for ReplayGain / LUFS Normalization
      this.preampGainNode = ctx.createGain();
      this.preampGainNode.gain.setValueAtTime(1.0, ctx.currentTime);

      // 2. Channel Volume Gain Node
      this.channelGainNode = ctx.createGain();
      this.channelGainNode.gain.setValueAtTime(this.volumeLevel, ctx.currentTime);

      // 3. DJ Biquad Filter Node (Default neutral 100% allpass bit-perfect pass-through)
      this.filterNode = ctx.createBiquadFilter();
      this.filterNode.type = 'allpass';
      this.filterNode.frequency.setValueAtTime(20000, ctx.currentTime);
      this.filterNode.Q.setValueAtTime(0, ctx.currentTime);

      // 4. Dedicated Low-Shelf Filter for EQ-Assisted Bass-Swap & AutoMix (200Hz)
      this.bassFilterNode = ctx.createBiquadFilter();
      this.bassFilterNode.type = 'lowshelf';
      this.bassFilterNode.frequency.setValueAtTime(200, ctx.currentTime);
      this.bassFilterNode.gain.setValueAtTime(0, ctx.currentTime);

      // 5. Stereo Panner Node
      if (typeof ctx.createStereoPanner === 'function') {
        this.pannerNode = ctx.createStereoPanner();
        this.pannerNode.pan.setValueAtTime(0, ctx.currentTime);
      }

      // Connect sub-graph: Preamp -> Filter -> BassFilter -> [Panner] -> ChannelGain -> Destination
      this.preampGainNode.connect(this.filterNode);
      this.filterNode.connect(this.bassFilterNode);

      if (this.pannerNode) {
        this.bassFilterNode.connect(this.pannerNode);
        this.pannerNode.connect(this.channelGainNode);
      } else {
        this.bassFilterNode.connect(this.channelGainNode);
      }
      this.channelGainNode.connect(destination);

      // Connect HTMLAudioElement source if available
      try {
        if (!this.sourceNode) {
          this.sourceNode = ctx.createMediaElementSource(this.audio);
        }
        this.sourceNode.connect(this.preampGainNode);
      } catch (err) {
        console.warn(`[DeckChannel ${this.name}] MediaElementSource already connected or notice:`, err);
      }
    } catch (err) {
      console.error(`[DeckChannel ${this.name}] Error creating audio graph:`, err);
    }
  }

  /**
   * Strict AudioNode disposal pipeline: explicitly disconnects all nodes
   * before garbage collection to eliminate audio context memory leaks.
   */
  public disposeNodes(): void {
    if (this.bufferSourceNode) {
      try {
        this.bufferSourceNode.stop();
        this.bufferSourceNode.disconnect();
      } catch {}
      this.bufferSourceNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }

    if (this.preampGainNode) {
      try {
        this.preampGainNode.disconnect();
      } catch {}
      this.preampGainNode = null;
    }

    if (this.filterNode) {
      try {
        this.filterNode.disconnect();
      } catch {}
      this.filterNode = null;
    }

    if (this.bassFilterNode) {
      try {
        this.bassFilterNode.disconnect();
      } catch {}
      this.bassFilterNode = null;
    }

    if (this.pannerNode) {
      try {
        this.pannerNode.disconnect();
      } catch {}
      this.pannerNode = null;
    }

    if (this.channelGainNode) {
      try {
        this.channelGainNode.disconnect();
      } catch {}
      this.channelGainNode = null;
    }
  }

  private destroyHls(): void {
    this.hlsLoadSeq += 1;
    this.hlsReadyPromise = null;
    if (this.hlsInstance) {
      try {
        this.hlsInstance.destroy();
      } catch {}
      this.hlsInstance = null;
    }
  }

  private isHlsStreamUrl(url: string, track: Track | null): boolean {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) return false;
    if (track?.isHls) return true;
    return (
      /\.m3u8(\?|$)/i.test(url) ||
      url.includes('media-streaming.soundcloud.cloud') ||
      url.includes('cf-hls-media.sndcdn.com')
    );
  }

  /**
   * Load track audio URL into deck HTMLAudioElement (with automatic HLS.js support for SoundCloud full streams)
   */
  public loadTrackUrl(track: Track, url: string, isObjectUrl = false): void {
    this.destroyHls();
    this.revokeCurrentUrl();
    this.track = track;
    this.objectUrl = isObjectUrl ? url : null;
    this.decodedBuffer = null;
    this.isBufferPlayback = false;
    this.isPreloaded = false;

    if (!isDirectNativeAudioMode()) {
      this.audio.crossOrigin = 'anonymous';
    } else {
      this.audio.removeAttribute('crossOrigin');
    }
    this.audio.preservesPitch = true;
    (this.audio as any).mozPreservesPitch = true;
    (this.audio as any).webkitPreservesPitch = true;
    this.audio.volume = 1.0;

    // Normalize URL cleanly without double-encoding existing %XX escapes (%2C, %26, etc.)
    let safeUrl = url;
    if (url.startsWith('http') || url.startsWith('/')) {
      safeUrl = normalizeStreamUrl(url);
    }
    this.lastLoadedSrc = safeUrl;

    if (this.isHlsStreamUrl(safeUrl, track)) {
      const canPlayNativeHls = Boolean(
        typeof this.audio.canPlayType === 'function' &&
        (this.audio.canPlayType('application/vnd.apple.mpegurl') ||
          this.audio.canPlayType('audio/mpegurl'))
      );
      if (canPlayNativeHls) {
        this.audio.src = safeUrl;
        this.audio.load();
        return;
      }

      const loadSeq = this.hlsLoadSeq;
      this.hlsReadyPromise = import('hls.js')
        .then(({ default: Hls }) => {
          if (loadSeq !== this.hlsLoadSeq) return;
          if (!Hls || !Hls.isSupported()) {
            this.audio.src = safeUrl;
            this.audio.load();
            return;
          }
          return new Promise<void>((resolve, reject) => {
            if (loadSeq !== this.hlsLoadSeq) {
              resolve();
              return;
            }
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              maxBufferLength: 30,
              backBufferLength: 30,
            });
            this.hlsInstance = hls;

            let settled = false;
            const settleOk = () => {
              if (!settled) {
                settled = true;
                clearTimeout(timeoutId);
                resolve();
              }
            };
            const settleErr = (err: Error) => {
              if (!settled) {
                settled = true;
                clearTimeout(timeoutId);
                reject(err);
              }
            };
            const timeoutId = setTimeout(settleOk, 4500);

            hls.on(Hls.Events.MANIFEST_PARSED, () => settleOk());
            hls.on(Hls.Events.ERROR, (_event: any, data: any) => {
              if (data?.fatal) {
                if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                  hls.startLoad();
                } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                  hls.recoverMediaError();
                } else {
                  settleErr(new Error(`HLS fatal error: ${data.details || data.type}`));
                }
              }
            });

            hls.attachMedia(this.audio);
            hls.on(Hls.Events.MEDIA_ATTACHED, () => {
              if (loadSeq === this.hlsLoadSeq) {
                hls.loadSource(safeUrl);
              }
            });
          });
        })
        .catch((err) => {
          if (loadSeq === this.hlsLoadSeq) {
            console.warn(`[DeckChannel ${this.name}] HLS.js load failed:`, err);
            throw err;
          }
        });
      return;
    }

    this.audio.src = safeUrl;
    this.audio.load();
  }

  /**
   * Preload decoded AudioBuffer into memory for zero-latency hot-swapping
   */
  public loadPreloadedBuffer(track: Track, buffer: AudioBuffer, url?: string): void {
    this.track = track;
    this.decodedBuffer = buffer;
    this.isPreloaded = true;
    if (url) {
      this.audio.src = url;
    }
  }

  /**
   * Set Deck Channel Volume (0.0 to 1.0) with optional smooth ramp
   */
  public setVolume(volume: number, rampDuration = 0.05): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.volumeLevel = clamped;

    if (this.channelGainNode && this.ctx && !isDirectNativeAudioMode()) {
      // Keep audio element at unity volume so Web Audio channelGainNode controls clean gain
      this.audio.volume = 1.0;
      const now = this.ctx.currentTime;
      this.channelGainNode.gain.cancelScheduledValues(now);
      if (rampDuration <= 0.03) {
        this.channelGainNode.gain.setTargetAtTime(clamped, now, 0.012);
      } else if (rampDuration > 0) {
        this.channelGainNode.gain.setValueAtTime(this.channelGainNode.gain.value, now);
        this.channelGainNode.gain.linearRampToValueAtTime(clamped, now + rampDuration);
      } else {
        this.channelGainNode.gain.setValueAtTime(clamped, now);
      }
    } else {
      try {
        this.audio.volume = clamped;
      } catch {}
    }
  }

  /**
   * Set ReplayGain Preamp Gain (Linear multiplier, e.g. 0.8 to 1.25)
   */
  public setPreampGain(linearGain: number): void {
    const safeGain = Math.max(0.1, Math.min(4.0, linearGain));
    if (this.preampGainNode && this.ctx) {
      const now = this.ctx.currentTime;
      this.preampGainNode.gain.cancelScheduledValues(now);
      this.preampGainNode.gain.setTargetAtTime(safeGain, now, 0.05);
    }
  }

  /**
   * Configure DJ Filter Sweep (lowpass, highpass, allpass neutral)
   */
  public setFilter(type: BiquadFilterType, frequency: number, q = 1.0, rampSec = 0.05): void {
    if (!this.filterNode || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.filterNode.type = type;
    this.filterNode.frequency.cancelScheduledValues(now);
    this.filterNode.Q.cancelScheduledValues(now);

    if (rampSec > 0) {
      this.filterNode.frequency.setValueAtTime(this.filterNode.frequency.value, now);
      this.filterNode.frequency.exponentialRampToValueAtTime(
        Math.max(20, Math.min(20000, frequency)),
        now + rampSec
      );
      this.filterNode.Q.setValueAtTime(q, now);
    } else {
      this.filterNode.frequency.setValueAtTime(Math.max(20, Math.min(20000, frequency)), now);
      this.filterNode.Q.setValueAtTime(q, now);
    }
  }

  /**
   * Reset filter to 100% neutral bit-perfect pass-through
   */
  public resetFilter(): void {
    if (!this.filterNode || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.filterNode.frequency.cancelScheduledValues(now);
    this.filterNode.Q.cancelScheduledValues(now);
    this.filterNode.type = 'allpass';
    this.filterNode.frequency.setValueAtTime(20000, now);
    this.filterNode.Q.setValueAtTime(0, now);
  }

  /**
   * Set dedicated low-shelf bass gain in dB (e.g. -18dB for Bass-Swap)
   */
  public setBassGain(gainDb: number, rampDuration = 0.05): void {
    if (!this.bassFilterNode || !this.ctx) return;
    const now = this.ctx.currentTime;
    const clampedDb = Math.max(-24, Math.min(12, gainDb));
    this.bassFilterNode.gain.cancelScheduledValues(now);
    if (rampDuration > 0) {
      this.bassFilterNode.gain.setValueAtTime(this.bassFilterNode.gain.value, now);
      this.bassFilterNode.gain.linearRampToValueAtTime(clampedDb, now + rampDuration);
    } else {
      this.bassFilterNode.gain.setValueAtTime(clampedDb, now);
    }
  }

  /**
   * Reset dedicated bass shelf filter to 0dB
   */
  public resetBassGain(rampDuration = 0.05): void {
    this.setBassGain(0, rampDuration);
  }

  /**
   * Vinyl Brake / Turntable Power-Down
   * Drops playbackRate exponentially from 1.0 to 0.01 over durationSec
   */
  public async triggerVinylBrake(durationSec = 0.75): Promise<void> {
    if (this.isVinylBraking) return;
    this.isVinylBraking = true;
    const startRate = this.audio.playbackRate || 1.0;
    const startTime = performance.now();
    const durationMs = durationSec * 1000;

    return new Promise<void>((resolve) => {
      const step = () => {
        const elapsed = performance.now() - startTime;
        const progress = Math.min(1.0, elapsed / durationMs);
        
        // Exponential deceleration curve
        const rate = Math.max(0.01, startRate * Math.pow(1.0 - progress, 2.5));
        this.setPlaybackRate(rate);

        if (progress < 1.0) {
          requestAnimationFrame(step);
        } else {
          this.pause();
          this.setPlaybackRate(1.0);
          this.isVinylBraking = false;
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  }

  /**
   * Beat-Quantized Loop Roll (1/4, 1/2, 1 Bar)
   * Repeats current beat segment with millisecond accuracy based on track BPM
   */
  public setLoopRoll(roll: null | '1/4' | '1/2' | '1', trackBpm = 120): void {
    if (this.loopRollTimer) {
      clearInterval(this.loopRollTimer);
      this.loopRollTimer = null;
    }

    if (!roll || !this.isPlaying()) return;

    const bpm = Math.max(60, Math.min(200, trackBpm || 120));
    const singleBeatSec = 60.0 / bpm;
    
    let rollDurationSec = singleBeatSec;
    if (roll === '1/4') rollDurationSec = singleBeatSec * 0.25;
    else if (roll === '1/2') rollDurationSec = singleBeatSec * 0.5;
    else if (roll === '1') rollDurationSec = singleBeatSec * 4.0; // 1 Bar = 4 beats

    const loopStartSec = this.getCurrentTime();
    const rollDurationMs = Math.max(40, rollDurationSec * 1000);

    this.loopRollTimer = setInterval(() => {
      if (this.isPlaying()) {
        this.seek(loopStartSec);
      }
    }, rollDurationMs);
  }

  /**
   * Pre-fader tap node (after EQ/Filter/Bass/Pan, before channel fader) for DJ Echo-Out tails
   */
  public getPreFaderSendNode(): AudioNode | null {
    return this.pannerNode || this.bassFilterNode || this.preampGainNode || null;
  }

  /**
   * Set stereo pan (-1.0 Left to +1.0 Right)
   */
  public setPan(pan: number): void {
    if (this.pannerNode && this.ctx) {
      const clamped = Math.max(-1, Math.min(1, pan));
      this.pannerNode.pan.setValueAtTime(clamped, this.ctx.currentTime);
    }
  }

  /**
   * Play deck
   */
  public async play(): Promise<void> {
    if (this.ctx && !isDirectNativeAudioMode() && (this.ctx.state === 'suspended' || (this.ctx as any).state === 'interrupted')) {
      await this.ctx.resume().catch(() => {});
    }

    if (this.isBufferPlayback && this.decodedBuffer && this.ctx && this.preampGainNode) {
      this.startBufferPlayback(this.bufferOffset);
      return;
    }

    if (this.hlsReadyPromise) {
      await this.hlsReadyPromise;
    }

    try {
      await this.audio.play();
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw err;
      }
      if (err.name === 'NotAllowedError') {
        console.warn(`[DeckChannel ${this.name}] Autoplay blocked: user gesture required`);
        throw err;
      }

      // Smart CORS / Redirect Fallback (skip for active HLS.js MediaSource streams):
      // If crossOrigin was set and playback threw an error (CORS policy failure or redirect without CORS),
      // strip crossOrigin, reload and retry playback directly.
      if (!this.hlsInstance && this.audio.crossOrigin) {
        console.warn(`[DeckChannel ${this.name}] Play failed with crossOrigin, falling back to direct stream without CORS:`, err);
        this.audio.removeAttribute('crossOrigin');
        const curSrc = this.lastLoadedSrc || this.audio.src;
        this.lastLoadedSrc = curSrc;
        this.audio.src = curSrc;
        this.audio.load();
        try {
          await this.audio.play();
          return;
        } catch (fallbackErr) {
          console.warn(`[DeckChannel ${this.name}] Direct fallback also failed:`, fallbackErr);
        }
      }

      throw err;
    }
  }

  /**
   * Pause deck
   */
  public pause(): void {
    if (this.isBufferPlayback && this.isBufferPlaying) {
      this.stopBufferPlayback();
    }
    this.audio.pause();
  }

  /**
   * Stop and reset deck position
   */
  public stop(): void {
    this.pause();
    this.seek(0);
  }

  /**
   * Seek deck to target timestamp in seconds
   */
  public seek(seconds: number): void {
    const safeTime = Math.max(0, seconds);
    if (this.isBufferPlayback) {
      this.bufferOffset = safeTime;
      if (this.isBufferPlaying) {
        this.startBufferPlayback(safeTime);
      }
    } else {
      try {
        if (isFinite(this.audio.duration) && this.audio.duration > 0) {
          this.audio.currentTime = Math.min(safeTime, this.audio.duration);
        } else if (this.audio.readyState >= 1) {
          this.audio.currentTime = safeTime;
        } else {
          // If metadata is still loading on iOS Safari, defer seek until loadedmetadata
          const onMeta = () => {
            try {
              this.audio.currentTime = safeTime;
            } catch {}
            this.audio.removeEventListener('loadedmetadata', onMeta);
          };
          this.audio.addEventListener('loadedmetadata', onMeta, { once: true });
        }
      } catch (err) {
        console.warn(`[DeckChannel ${this.name}] Seek error:`, err);
      }
    }
  }

  /**
   * Playback rate control (0.5x to 2.0x)
   */
  public setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.25, Math.min(4.0, rate));
    this.audio.playbackRate = clamped;
    if (this.bufferSourceNode) {
      this.bufferSourceNode.playbackRate.setValueAtTime(
        clamped,
        this.ctx ? this.ctx.currentTime : 0
      );
    }
  }

  /**
   * Get current playback timestamp
   */
  public getCurrentTime(): number {
    if (this.isBufferPlayback && this.isBufferPlaying && this.ctx) {
      return this.bufferOffset + (this.ctx.currentTime - this.bufferStartTime);
    }
    return this.audio.currentTime || 0;
  }

  /**
   * Get current duration
   */
  public getDuration(): number {
    if (this.decodedBuffer) {
      return this.decodedBuffer.duration;
    }
    return isFinite(this.audio.duration) ? this.audio.duration : this.track?.duration || 0;
  }

  /**
   * Check if deck is playing
   */
  public isPlaying(): boolean {
    if (this.isBufferPlayback) {
      return this.isBufferPlaying;
    }
    return !this.audio.paused && !this.audio.ended && this.audio.readyState >= 2;
  }

  /**
   * Revoke existing ObjectURL to free blob memory
   */
  public revokeCurrentUrl(): void {
    if (this.objectUrl) {
      try {
        URL.revokeObjectURL(this.objectUrl);
      } catch {}
      this.objectUrl = null;
    }
  }

  /**
   * Full teardown of deck channel
   */
  public dispose(): void {
    this.stop();
    this.destroyHls();
    this.revokeCurrentUrl();
    this.disposeNodes();
    this.audio.src = '';
    this.decodedBuffer = null;
    this.track = null;
  }

  // --- Internal Buffer Helpers ---
  private startBufferPlayback(offsetSec: number): void {
    if (!this.ctx || !this.decodedBuffer || !this.preampGainNode) return;
    this.stopBufferPlayback();

    try {
      this.bufferSourceNode = this.ctx.createBufferSource();
      this.bufferSourceNode.buffer = this.decodedBuffer;
      this.bufferSourceNode.connect(this.preampGainNode);

      this.bufferStartTime = this.ctx.currentTime;
      this.bufferOffset = offsetSec;
      this.isBufferPlaying = true;
      this.bufferSourceNode.start(0, offsetSec);

      this.bufferSourceNode.onended = () => {
        this.isBufferPlaying = false;
      };
    } catch (err) {
      console.warn(`[DeckChannel ${this.name}] Buffer playback error:`, err);
    }
  }

  private stopBufferPlayback(): void {
    if (this.bufferSourceNode) {
      try {
        this.bufferSourceNode.stop();
        this.bufferSourceNode.disconnect();
      } catch {}
      this.bufferSourceNode = null;
    }
    this.isBufferPlaying = false;
  }
}
