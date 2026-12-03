import { create } from 'zustand';
import { djAudioEngine } from '../lib/audioEngine';
import { updateMediaSessionPosition } from '../audio/mediaSession';
import { registerUserSyncStoreBridge } from '../services/userSyncService';
import { createPlaybackSlice } from './slices/playbackSlice';
import { createQueueSlice } from './slices/queueSlice';
import { createDspSlice } from './slices/dspSlice';
import { createLibrarySlice } from './slices/librarySlice';
import { createUiSlice } from './slices/uiSlice';
import { bindAudioEngineCallbacks } from './storeHelpers';
import type { PlayerState } from './storeTypes';

export { EQ_PRESETS, MAX_USER_QUEUE } from './storeTypes';
export type {
  ToastItem,
  NavEntry,
  SleepTimerSetting,
  NextTrackResolution,
  PlayerState,
} from './storeTypes';
export { resolveTrackAudioSource, resolveNextQueueTrack } from './storeHelpers';

export const usePlayerStore = create<PlayerState>((set, get, api) => {
  bindAudioEngineCallbacks(set, get);

  return {
    ...createPlaybackSlice(set, get, api),
    ...createQueueSlice(set, get, api),
    ...createDspSlice(set, get, api),
    ...createLibrarySlice(set, get, api),
    ...createUiSlice(set, get, api),
  };
});

registerUserSyncStoreBridge({
  getState: () => {
    const s = usePlayerStore.getState();
    return {
      automixDuration: s.automixDuration,
      automixStyle: s.automixStyle,
    };
  },
  setState: (partial) => usePlayerStore.setState(partial as Partial<PlayerState>),
});

// Seamless background-to-foreground UI synchronization
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      try {
        const snap = djAudioEngine.syncPlaybackState();
        const current = usePlayerStore.getState().currentTrack;
        if (snap.duration > 0 || snap.isPlaying) {
          usePlayerStore.setState({
            currentTime: snap.currentTime,
            duration: snap.duration > 0 ? snap.duration : usePlayerStore.getState().duration,
            isPlaying: snap.isPlaying,
          });
          if (current) {
            updateMediaSessionPosition(
              snap.duration > 0 ? snap.duration : usePlayerStore.getState().duration,
              snap.currentTime
            );
          }
        }
      } catch (err) {
        console.warn('Playback state synchronization error:', err);
      }
    }
  });
}
