import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import type { Track } from '../types';

vi.mock('../lib/audioEngine', () => ({
  djAudioEngine: {
    setCallbacks: vi.fn(),
    beginTrackSwitch: vi.fn(),
    endTrackSwitch: vi.fn(),
    primeDecks: vi.fn(),
    cancelActiveTransitions: vi.fn(),
    setAutoMixStyle: vi.fn(),
    isPlaying: vi.fn().mockReturnValue(false),
  },
  audioBufferPool: {},
}));

vi.mock('../services/userSyncService', () => ({
  registerUserSyncStoreBridge: vi.fn(),
  userSyncService: { init: vi.fn() },
}));

vi.mock('../utils/haptics', () => ({
  triggerHaptic: vi.fn(),
}));

function makeTracks(count: number): Track[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `virt_trk_${idx + 1}`,
    title: `Track ${idx + 1}`,
    artist: `Artist ${(idx % 25) + 1}`,
    album: `Album ${(idx % 10) + 1}`,
    duration: 200,
    trackNumber: idx + 1,
    artworkUrl: './logo.svg',
    coverUrl: './logo.svg',
    audioUrl: `https://cdn.example.com/songs/${idx + 1}.mp3`,
    source: 'online',
    dateAdded: 1700000000000 + idx,
  }));
}

describe('Virtualized TrackList Bounded DOM Rendering', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { onLine: true, userAgent: 'Mozilla/5.0' });
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    });
  });

  it('bounds rendered desktop DOM rows to viewport window + overscan for 1,200+ tracks', async () => {
    const { VirtualizedDesktopTrackList, TRACKLIST_VIRTUALIZATION_CONFIG } = await import(
      '../components/library/TrackList'
    );

    const tracks = makeTracks(1200);
    const html = renderToStaticMarkup(
      React.createElement(VirtualizedDesktopTrackList, {
        tracks,
        onContextMenu: vi.fn(),
      })
    );

    const expectedTotalHeight = 1200 * TRACKLIST_VIRTUALIZATION_CONFIG.desktopRowHeight;
    expect(html).toContain(`height:${expectedTotalHeight}px`);

    const renderedRowIndices = html.match(/data-index="\d+"/g) || [];
    // Initial 800px height / 72px (~12 visible) + overscan(8) should mount << 40 rows out of 1,200
    expect(renderedRowIndices.length).toBeGreaterThan(0);
    expect(renderedRowIndices.length).toBeLessThanOrEqual(35);
  });

  it('bounds rendered mobile DOM rows to viewport window + overscan for 1,200+ tracks', async () => {
    const { VirtualizedMobileTrackList, TRACKLIST_VIRTUALIZATION_CONFIG } = await import(
      '../components/library/TrackList'
    );

    const tracks = makeTracks(1200);
    const html = renderToStaticMarkup(
      React.createElement(VirtualizedMobileTrackList, {
        tracks,
        onOpenActionSheet: vi.fn(),
      })
    );

    const expectedTotalHeight = 1200 * TRACKLIST_VIRTUALIZATION_CONFIG.mobileRowHeight;
    expect(html).toContain(`height:${expectedTotalHeight}px`);

    const renderedRowIndices = html.match(/data-index="\d+"/g) || [];
    // Initial 844px height / 58px (~15 visible) + overscan(10) should mount << 45 rows out of 1,200
    expect(renderedRowIndices.length).toBeGreaterThan(0);
    expect(renderedRowIndices.length).toBeLessThanOrEqual(45);
  });

  it('contains zero per-frame setScrollTop scroll listeners in TrackList.tsx', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/library/TrackList.tsx'),
      'utf8'
    );
    expect(src).not.toContain('setScrollTop');
    expect(src).toContain('@tanstack/react-virtual');
  });
});
