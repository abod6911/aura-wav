export interface LyricLine {
  time: number; // in seconds
  text: string;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number; // in seconds
  trackNumber?: number;
  year?: string | number;
  genre?: string;
  category?: string;
  artworkUrl?: string;
  coverUrl?: string; // Spotify alias for artworkUrl
  audioUrl?: string;
  previewUrl?: string; // Direct Apple Music / iTunes high-fidelity audio stream
  fileName?: string;
  dominantColor?: string;
  accentColor?: string; // Spotify alias for dominantColor
  secondaryColor?: string;
  lyrics?: string;
  syncedLyrics?: LyricLine[];
  file?: File;
  blob?: Blob;
  source: 'local' | 'demo' | 'online';
  storageType?: 'opfs' | 'indexeddb';
  dateAdded: number;
  // Professional DJ & Acoustic Metadata
  bpm?: number;
  key?: string; // Camelot standard (e.g. '8A', '8B')
  camelotKey?: string; // Explicit Camelot alias (e.g. '8A', '11B')
  keyLabel?: string; // Musical key notation (e.g. 'A minor')
  lufs?: number; // Integrated loudness (e.g. -14.0)
  gain?: number; // ReplayGain track gain in dB (e.g. -2.5)
  isPreview?: boolean;
  isHls?: boolean;
  streamSource?: string;
  unavailable?: boolean;
  isCorrupted?: boolean;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
  coverUrl?: string;
  sharedPlaylistId?: string;
  shareCode?: string;
}

export interface EqualizerPreset {
  name: string;
  nameAr: string;
  gains: [number, number, number, number, number]; // 60Hz, 250Hz, 1kHz, 4kHz, 16kHz
}

export type PlaybackState = 'idle' | 'buffering' | 'playing' | 'paused' | 'error';
export type RepeatMode = 'off' | 'all' | 'one';
export type ViewTab = 'home' | 'search' | 'library' | 'favorites' | 'playlists' | 'settings' | 'artist' | 'album' | 'genre' | 'smart_mix';
