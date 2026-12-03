import type { EqualizerPreset } from '../../types';
import { djAudioEngine, type AutoMixStyle, type ReverbSpace, type SpatialMode } from '../../lib/audioEngine';
import { getDB } from '../../lib/metadata';
import { triggerHaptic } from '../../utils/haptics';
import { userSyncService } from '../../services/userSyncService';
import type { DspSliceState, StoreSlice } from '../storeTypes';

export const createDspSlice: StoreSlice<DspSliceState> = (set, get) => ({
  automixEnabled: true,
  automixDuration: 5,
  automixStyle:
    (typeof localStorage !== 'undefined' && (localStorage.getItem('aura_automix_style') as AutoMixStyle)) || 'crossfade',
  isAutoMixingLive: false,
  eqGains: [0, 0, 0, 0, 0],
  activeEqPreset: 'Flat',
  bassBoost: 0,
  spatialAudio: false,
  spatialMode: 'off' as SpatialMode,
  loudnessNormalization: true,
  harmonicMixEnabled:
    typeof localStorage !== 'undefined' && localStorage.getItem('aura_harmonic_mix') === 'true',
  analogWarmth: 0,
  karaokeMode: false,
  karaokeVocalLevel: 0.85,
  activeMoodFilter: null,
  reverbSpace: 'off' as ReverbSpace,
  hapticFeedbackEnabled: false,
  reactiveVisualsEnabled: true,
  activeLoopRoll: null,

  setAutoMix: (enabled: boolean, duration?: number) => {
    triggerHaptic('medium');
    const dur = duration !== undefined ? duration : get().automixDuration;
    djAudioEngine.setAutoMix(enabled, dur);
    set({ automixEnabled: enabled, automixDuration: dur });
    getDB().then((db) => db.put('settings', { enabled, duration: dur }, 'automix'));
    userSyncService.syncSettings({ automix_duration: dur });
  },

  setAutomixStyle: (style: AutoMixStyle) => {
    djAudioEngine.setAutoMixStyle(style);
    set({ automixStyle: style });
    try {
      localStorage.setItem('aura_automix_style', style);
    } catch {}
    userSyncService.syncSettings({ automix_style: style });
  },

  triggerAutoMixNow: async () => {
    const s = get();
    if (!s.currentTrack || djAudioEngine.isMixActive()) return;
    if (!s.automixEnabled) {
      s.setAutoMix(true);
    }
    if (!s.isPlaying && !djAudioEngine.isPlaying()) {
      await djAudioEngine.play();
      set({ isPlaying: true, playbackState: 'playing' });
    }
    await get().nextTrack({ isAutoMixTrigger: true, forceImmediate: false });
  },

  playDJSound: (effect: 'scratch' | 'airhorn' | 'echo_drop' | 'laser' | 'cheer') => {
    djAudioEngine.playDJSound(effect);
  },

  setBassBoost: (level: number) => {
    const clamped = Math.max(0, Math.min(18, isNaN(level) ? 0 : level));
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setBassBoost(clamped);
    set({ bassBoost: clamped });
  },

  toggleSpatialAudio: () => {
    const next = !get().spatialAudio;
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setSpatialAudio(next);
    set({ spatialAudio: next });
    get().addToast(
      next
        ? 'تم تفعيل الصوت المكاني ثلاثي الأبعاد (Apple Spatial Audio)'
        : 'تم إيقاف الصوت المكاني (Standard Stereo)',
      undefined,
      'info'
    );
  },

  setSpatialAudio: (enabled: boolean) => {
    djAudioEngine.initContext().catch(() => {});
    const mode = enabled ? 'concert' : 'off';
    djAudioEngine.setSpatialMode(mode);
    set({ spatialAudio: enabled, spatialMode: mode });
  },

  setSpatialMode: (mode: SpatialMode) => {
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setSpatialMode(mode);
    set({ spatialMode: mode, spatialAudio: mode !== 'off' });
    const names: Record<SpatialMode, string> = {
      off: 'صوت ستيريو مباشر (Direct Stereo)',
      concert: 'قاعة حفلات كبرى (Grand Concert Hall)',
      studio: 'استوديو نقي (Hi-Fi Studio)',
      club: 'نادي ونظام بيز (Club Lounge)',
      '8d': 'صوت محيطي 8D فضائي (360° Spatial Orbit)',
    };
    get().addToast(`تم تفعيل: ${names[mode]}`, undefined, 'info');
  },

  setLoudnessNormalization: (enabled: boolean) => {
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setLoudnessNormalization(enabled);
    set({ loudnessNormalization: enabled });
    get().addToast(
      enabled
        ? 'تم تفعيل تطبيع الصوت الذكي (Smart Loudness EBU R128)'
        : 'تم إيقاف تطبيع الصوت (Standard Dynamics)',
      undefined,
      'info'
    );
  },

  setHarmonicMixEnabled: (enabled: boolean) => {
    triggerHaptic('light');
    set({ harmonicMixEnabled: enabled });
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('aura_harmonic_mix', String(enabled));
      }
    } catch {}
    get().addToast(
      enabled
        ? 'تم تفعيل الميكس الهارموني الذكي (Camelot + BPM)'
        : 'تم إيقاف الترتيب الهارموني التلقائي',
      undefined,
      'info'
    );
  },

  setAnalogWarmth: (level: number) => {
    const clamped = Math.max(0, Math.min(100, isNaN(level) ? 0 : level));
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setAnalogWarmth(clamped);
    set({ analogWarmth: clamped });
  },

  setKaraokeMode: (enabled: boolean) => {
    djAudioEngine.initContext().catch(() => {});
    const level = get().karaokeVocalLevel ?? 0.85;
    djAudioEngine.setKaraokeMode(enabled, level);
    set({ karaokeMode: enabled });
    get().addToast(
      enabled
        ? 'تم تفعيل وضع الكاريوكي وعزل صوت المغني (Karaoke Vocal Cut)'
        : 'تم إيقاف وضع الكاريوكي والعودة للستيريو الأصلي',
      undefined,
      'info'
    );
  },

  setKaraokeVocalLevel: (level: number) => {
    const clamped = Math.max(0, Math.min(1, isNaN(level) ? 0.85 : level));
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setKaraokeLevel(clamped);
    set({ karaokeVocalLevel: clamped });
  },

  triggerVinylBrake: async () => {
    set({ isPlaying: false, activeLoopRoll: null });
    get().addToast('📀 Vinyl Brake / Turntable Power-Down', undefined, 'info');
    await djAudioEngine.triggerVinylBrake();
  },

  setLoopRoll: (roll: null | '1/4' | '1/2' | '1') => {
    djAudioEngine.initContext().catch(() => {});
    set({ activeLoopRoll: roll });
    djAudioEngine.setLoopRoll(roll);
    if (roll) {
      get().addToast(`🔁 Beat Loop Roll: ${roll} Beat`, undefined, 'info');
    }
  },

  toggle8DSpatial: () => {
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.toggle8DSpatial();
    const newMode = djAudioEngine.getSpatialMode();
    set({ spatialMode: newMode, spatialAudio: newMode !== 'off' });
    get().addToast(
      newMode === '8d' ? '🎧 تم تفعيل الصوت المحيطي 8D Binaural مع تثبيت البيس' : 'تم إيقاف الصوت المحيطي 8D',
      undefined,
      'info'
    );
  },

  setActiveMoodFilter: (filter: string | null) => {
    set({ activeMoodFilter: filter });
  },

  setReverbSpace: (space: ReverbSpace) => {
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setReverbSpace(space);
    set({ reverbSpace: space });
    const spaceNames: Record<ReverbSpace, string> = {
      off: 'بدون صدى (Studio Direct)',
      studio: 'استوديو صوتي هادئ (Acoustic Studio)',
      arena: 'صالة حفلات ضخمة (Live Arena)',
      car: 'داخل سيارة فاخرة (Luxury Car)',
      vinyl_lounge: 'صالون الفينيل الدافئ (Vinyl Lounge)',
    };
    get().addToast(`بيئة الاستماع: ${spaceNames[space]}`, undefined, 'info');
  },

  setHapticFeedbackEnabled: (enabled: boolean) => {
    djAudioEngine.setHapticFeedback(enabled);
    set({ hapticFeedbackEnabled: enabled });
    if (enabled && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate([25, 40, 25]);
      } catch {}
    }
    get().addToast(
      enabled ? 'تم تفعيل الاهتزاز اللمسي مع ضربات البيز' : 'تم إيقاف الاهتزاز اللمسي',
      undefined,
      'info'
    );
  },

  setReactiveVisualsEnabled: (enabled: boolean) => {
    set({ reactiveVisualsEnabled: enabled });
  },

  setEqGain: (index: number, gain: number) => {
    const newGains = [...get().eqGains] as [number, number, number, number, number];
    newGains[index] = isNaN(gain) ? 0 : gain;
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setEqGains(newGains);
    set({ eqGains: newGains, activeEqPreset: 'Custom' });
    try {
      localStorage.setItem('aura_eq_gains', JSON.stringify(newGains));
      localStorage.setItem('aura_eq_preset', 'Custom');
    } catch {}
    userSyncService.syncSettings({ eq_gains: newGains, eq_preset: 'Custom' });
  },

  applyEqPreset: (preset: EqualizerPreset) => {
    djAudioEngine.initContext().catch(() => {});
    djAudioEngine.setEqGains(preset.gains);
    try {
      localStorage.setItem('aura_eq_gains', JSON.stringify(preset.gains));
      localStorage.setItem('aura_eq_preset', preset.name);
    } catch {}
    userSyncService.syncSettings({
      eq_gains: preset.gains as [number, number, number, number, number],
      eq_preset: preset.name,
    });
    const extraBass =
      preset.name === 'Bass Boost'
        ? 10
        : preset.name === 'Hip Hop / R&B'
        ? 6
        : preset.name === 'Electronic / EDM'
        ? 7
        : 0;
    djAudioEngine.setBassBoost(extraBass);
    set({
      eqGains: [...preset.gains],
      activeEqPreset: preset.name,
      bassBoost: extraBass,
    });
    get().addToast(`تم تفعيل وضع: ${preset.nameAr}`, undefined, 'info');
  },
});
