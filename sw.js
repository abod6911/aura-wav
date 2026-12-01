const CACHE_NAME = 'aura-wav-v30-1796150324524';
const ARTWORK_CACHE_NAME = 'aurawave-artwork-v1';
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './data/cloudCatalog.json',
  './logo.svg',
  './favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './fonts/fonts.css',
  './assets/AppleSwitch-DsYKwreE.js',
  './assets/audioTimer.worker-CL4XEJFx.js',
  './assets/CarPlayMode-AFcE61w4.js',
  './assets/CarPlayMode-ah4A23AC.js',
  './assets/CarPlayMode-Bi1dFcAG.js',
  './assets/CarPlayMode-CJSOw619.js',
  './assets/CarPlayMode-CLSayg1c.js',
  './assets/CarPlayMode-Cqo510_Y.js',
  './assets/CarPlayMode-CwEVp3da.js',
  './assets/CarPlayMode-CYbVehy0.js',
  './assets/CarPlayMode-DrfIT55r.js',
  './assets/CloudUploaderModal-B6zym5TW.js',
  './assets/CloudUploaderModal-BM3VyFtE.js',
  './assets/CloudUploaderModal-Bu2tDLp2.js',
  './assets/CloudUploaderModal-Bw6Iq5zp.js',
  './assets/CloudUploaderModal-BXd6VU6W.js',
  './assets/CloudUploaderModal-CLJ9CjOR.js',
  './assets/CloudUploaderModal-CrM4anLM.js',
  './assets/CloudUploaderModal-DGL-S75P.js',
  './assets/CloudUploaderModal-DGmdZOgS.js',
  './assets/CloudUploaderModal-DHw5rssB.js',
  './assets/CloudUploaderModal-DZEW_Suw.js',
  './assets/CloudUploaderModal-eBmr4XQD.js',
  './assets/CloudUploaderModal-LFMj81RD.js',
  './assets/CloudUploaderModal-xS9hfuik.js',
  './assets/CloudUploaderModal-_yTkwSJJ.js',
  './assets/confetti.module-Uxh4CK4s.js',
  './assets/EqualizerModal-Bc2EKDDq.js',
  './assets/EqualizerModal-Bv9ofKED.js',
  './assets/EqualizerModal-CSXaK8LI.js',
  './assets/EqualizerModal-DOoAmKyQ.js',
  './assets/EqualizerModal-iC09IX-z.js',
  './assets/EqualizerModal-lejwud2e.js',
  './assets/EqualizerModal-o-9MntCR.js',
  './assets/EqualizerModal-PZ-uqjd4.js',
  './assets/EqualizerModal-XSSnSkS2.js',
  './assets/fileScanner-B0iT3Ub3.js',
  './assets/fileScanner-BPVL3fbb.js',
  './assets/fileScanner-hUEWOSt-.js',
  './assets/ImportModal-4pklh0MT.js',
  './assets/ImportModal-5pjYJ7PO.js',
  './assets/ImportModal-BTYsiccE.js',
  './assets/ImportModal-C-msfj4Q.js',
  './assets/ImportModal-C98yQXIY.js',
  './assets/ImportModal-CDPdmHAD.js',
  './assets/ImportModal-CkjoupaR.js',
  './assets/ImportModal-Cw6mGCfh.js',
  './assets/ImportModal-De5aIvzg.js',
  './assets/index-1viF-SSx.css',
  './assets/index-2sjahLoj.css',
  './assets/index-4dH0W3yU.js',
  './assets/index-aEtZTWMa.css',
  './assets/index-B2cUAg1c.js',
  './assets/index-CEPyWzF2.css',
  './assets/index-Cj1K4Rmh.js',
  './assets/index-CkA5bKYE.js',
  './assets/index-CKkpaMzl.js',
  './assets/index-CTBpS-mS.css',
  './assets/index-CWTlZHuF.js',
  './assets/index-CXF_-P3u.js',
  './assets/index-D5EKPt2p.js',
  './assets/index-D5u6cME5.css',
  './assets/index-DFbBAwLk.js',
  './assets/index-DHL89a2K.js',
  './assets/index-DomTyoaQ.js',
  './assets/index-Dr6_cQGD.js',
  './assets/index-Dv2xlTMo.css',
  './assets/index-ENRO1p35.js',
  './assets/index-HvxotAuw.css',
  './assets/index-V8Ogunqk.js',
  './assets/index-XAeo4l9s.js',
  './assets/index-_drMedNB.css',
  './assets/KeyboardShortcutsModal-B2bbyY7E.js',
  './assets/KeyboardShortcutsModal-B3gG-I5L.js',
  './assets/KeyboardShortcutsModal-BHz7inQ_.js',
  './assets/KeyboardShortcutsModal-CGWmY21H.js',
  './assets/KeyboardShortcutsModal-CMeLvFzt.js',
  './assets/KeyboardShortcutsModal-Dp0qmTSQ.js',
  './assets/KeyboardShortcutsModal-DwO-siYO.js',
  './assets/KeyboardShortcutsModal-rUJyJ53O.js',
  './assets/KeyboardShortcutsModal-_1RScI_T.js',
  './assets/QueueDrawer-Bb727bxU.js',
  './assets/QueueDrawer-BbrxWtSA.js',
  './assets/QueueDrawer-CdV5B3OO.js',
  './assets/QueueDrawer-CjdHc3bk.js',
  './assets/QueueDrawer-CstNhtzR.js',
  './assets/QueueDrawer-CY-uwTpY.js',
  './assets/QueueDrawer-Db1GWNwF.js',
  './assets/QueueDrawer-Dd3Bt9-O.js',
  './assets/QueueDrawer-Df7dNdIM.js',
  './assets/QueueDrawer-DFf0ibgq.js',
  './assets/QueueDrawer-DoCbr-_B.js',
  './assets/QueueDrawer-Ds0b2UdV.js',
  './assets/QueueDrawer-DyJuiFpp.js',
  './assets/QueueDrawer-jvXkgb--.js',
  './assets/QueueDrawer-QF-tvGM0.js',
  './assets/rolldown-runtime-hePW80VL.js',
  './assets/SettingsModal-BcDKRf_Z.js',
  './assets/SettingsModal-Bf6YJllz.js',
  './assets/SettingsModal-CGH-_ZaH.js',
  './assets/SettingsModal-Cn2uOP3S.js',
  './assets/SettingsModal-CRDAkKJK.js',
  './assets/SettingsModal-Ct3F1Sga.js',
  './assets/SettingsModal-CXpBBF8H.js',
  './assets/SettingsModal-C_3oEdVT.js',
  './assets/SettingsModal-d-r1Qn8u.js',
  './assets/SettingsModal-Dq5tLXN4.js',
  './assets/SettingsModal-DQFMASWz.js',
  './assets/SettingsModal-DTpTRLD-.js',
  './assets/SettingsModal-L9T20vs7.js',
  './assets/SettingsModal-UPJP51c3.js',
  './assets/SettingsModal-YS4TWmuP.js',
  './assets/SleepTimerModal-BdJ4q3Yo.js',
  './assets/SleepTimerModal-Byv-kpcc.js',
  './assets/SleepTimerModal-C1hIqo5U.js',
  './assets/SleepTimerModal-C1QM2958.js',
  './assets/SleepTimerModal-CSlZ3X2o.js',
  './assets/SleepTimerModal-D1yVrqvy.js',
  './assets/SleepTimerModal-DDPYG1aw.js',
  './assets/SleepTimerModal-Dq9dPI1p.js',
  './assets/SleepTimerModal-Dx2cXI-s.js',
  './assets/SpotlightCommandModal-0r2gVVyy.js',
  './assets/SpotlightCommandModal-B3T06U0r.js',
  './assets/SpotlightCommandModal-BBTXpZVp.js',
  './assets/SpotlightCommandModal-bEteOq5B.js',
  './assets/SpotlightCommandModal-BmlGxJjv.js',
  './assets/SpotlightCommandModal-BV-cHZAW.js',
  './assets/SpotlightCommandModal-BYK-31Me.js',
  './assets/SpotlightCommandModal-CC1UsllS.js',
  './assets/SpotlightCommandModal-CKRMxSSS.js',
  './assets/SpotlightCommandModal-Ds1IMFrf.js',
  './assets/SpotlightCommandModal-DWRRG2Vz.js',
  './assets/SpotlightCommandModal-eAWKFzYc.js',
  './assets/SpotlightCommandModal-pfPyLwka.js',
  './assets/SpotlightCommandModal-VqP8YjPy.js',
  './assets/SpotlightCommandModal-yVajBcll.js',
  './assets/SyncedLyrics-BdRivi2a.js',
  './assets/SyncedLyrics-BGDWiGPD.js',
  './assets/SyncedLyrics-BIU6xkQl.js',
  './assets/SyncedLyrics-Br0S09Tr.js',
  './assets/SyncedLyrics-Btojhw80.js',
  './assets/SyncedLyrics-C2Mj0T_B.js',
  './assets/SyncedLyrics-Cb-MOVn5.js',
  './assets/SyncedLyrics-CiAdBqFX.js',
  './assets/SyncedLyrics-Ckxj18u6.js',
  './assets/SyncedLyrics-CTgfuMBv.js',
  './assets/SyncedLyrics-CuRhfFog.js',
  './assets/SyncedLyrics-CVjJ2aMe.js',
  './assets/SyncedLyrics-D6xf-IEM.js',
  './assets/SyncedLyrics-DQtvb57K.js',
  './assets/SyncedLyrics-oS5eU0sY.js',
  './assets/SyncPartyModal-BJiCJQLe.js',
  './assets/SyncPartyModal-C6sHH5vs.js',
  './assets/SyncPartyModal-CcLm04Ni.js',
  './assets/TrackEditModal-b-6PRFU3.js',
  './assets/TrackEditModal-Bbdi12OF.js',
  './assets/TrackEditModal-BK-hRyK5.js',
  './assets/TrackEditModal-bmPgrdQZ.js',
  './assets/TrackEditModal-B_s_PpoB.js',
  './assets/TrackEditModal-C1nwTHQ2.js',
  './assets/TrackEditModal-CjaqMK_E.js',
  './assets/TrackEditModal-DFpNRI5m.js',
  './assets/TrackEditModal-DI1SilzC.js',
  './assets/TrackEditModal-DKWRwErK.js',
  './assets/TrackEditModal-Du9bqs28.js',
  './assets/TrackEditModal-GwVb258J.js',
  './assets/TrackEditModal-qV2ThCPR.js',
  './assets/TrackEditModal-UFCKFGD9.js',
  './assets/TrackEditModal-vgSnFGMU.js',
  './assets/urlUtils-BUwnyhPu.js',
  './assets/usePlayerStore-BloKC6tJ.js',
  './assets/usePlayerStore-BquQDLYL.js',
  './assets/usePlayerStore-CDnSc4uD.js',
  './assets/usePlayerStore-DbKkhsPy.js',
  './assets/usePlayerStore-DOVTUqrM.js',
  './assets/usePlayerStore-DtSMnxm_.js',
  './assets/usePlayerStore-DuM1MH-x.js',
  './assets/usePlayerStore-LC2sskP-.js',
  './assets/usePlayerStore-PDnvLpmv.js',
  './assets/vendor-dexie-D3KjN6fK.js',
  './assets/vendor-framer-DJAApD2u.js',
  './assets/vendor-icons-BHl_V25Z.js',
  './assets/vendor-icons-BvX08sAl.js',
  './assets/vendor-icons-D-Hgzy_H.js',
  './assets/vendor-icons-DTrxtU2Y.js',
  './assets/vendor-react-CWks85gD.js'
];

const OFFLINE_ARTWORK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300"><rect width="300" height="300" fill="%23141418"/><circle cx="150" cy="150" r="48" fill="%23202028"/><path d="M142 128v44l26-22z" fill="%23FA2D48"/></svg>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('[SW] Non-critical precache warning:', err);
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          // Purge all old caches (previous app versions and legacy image caches)
          if (
            (key.startsWith('aura-wav-') && key !== CACHE_NAME) ||
            key === 'aura-wav-images-v1'
          ) {
            console.log('[SW] Purging old cache:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = event.request.url;

  // 1. Strict Audio Exclusion: Audio streams (MP3/WAV/AAC/FLAC), Hugging Face CDN, and Range requests
  // MUST NEVER be saved to Cache API to prevent memory bloat and Safari audio crashes.
  if (
    event.request.method !== 'GET' ||
    !url.startsWith('http') ||
    event.request.headers.has('range') ||
    /\.(mp3|m4a|wav|flac|aac|ogg|opus)(\?|$)/i.test(url) ||
    url.includes('huggingface.co') ||
    url.includes('cdn-lfs.huggingface.co') ||
    url.includes('/songs/') ||
    url.includes('/api/')
  ) {
    return;
  }

  // 2. Artwork Images: Cache-first with network fallback, opaque cross-origin caching, and SVG fallback
  if (
    event.request.destination === 'image' ||
    /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(url) ||
    url.includes('mzstatic.com') ||
    url.includes('/covers/')
  ) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ARTWORK_CACHE_NAME);
        const cached = await cache.match(event.request, { ignoreSearch: true });
        if (cached) return cached;

        try {
          const resp = await fetch(event.request);
          if (resp && (resp.status === 200 || resp.type === 'opaque')) {
            cache.put(event.request, resp.clone()).catch(() => {});
          }
          return resp;
        } catch {
          // Offline fallback: serve inline SVG placeholder instead of broken image icon
          return new Response(OFFLINE_ARTWORK_SVG, {
            status: 200,
            headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' },
          });
        }
      })()
    );
    return;
  }

  // 3. Catalog Data & JSON: Stale-While-Revalidate (Instant offline response + background refresh)
  if (url.includes('/catalog') || url.includes('catalog-data') || url.endsWith('.json')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cachedResponse = await cache.match(event.request);

        const fetchPromise = fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(event.request, networkResponse.clone()).catch(() => {});
            }
            return networkResponse;
          })
          .catch(() => cachedResponse);

        return cachedResponse || fetchPromise;
      })()
    );
    return;
  }

  // 4. Navigation Requests (HTML document): NETWORK-FIRST with offline fallback to cached index.html
  if (event.request.mode === 'navigate' || event.request.destination === 'document') {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return networkResponse;
        })
        .catch(() => {
          return caches.match(event.request)
            .then((res) => res || caches.match('/index.html'))
            .then((res) => res || caches.match('/'));
        })
    );
    return;
  }

  // 5. Critical UI Assets (JS, CSS, Fonts): NETWORK-FIRST strategy with instant offline cache fallback
  event.respondWith(
    fetch(event.request)
      .then(async (networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const copy = networkResponse.clone();
          const cache = await caches.open(CACHE_NAME);
          cache.put(event.request, copy).catch(() => {});
        }
        return networkResponse;
      })
      .catch(async () => {
        // Network unavailable: fall back to cached version
        const cached = await caches.match(event.request);
        if (cached) return cached;

        // If specific hashed JS/CSS is missing, attempt closest match in cache
        const cache = await caches.open(CACHE_NAME);
        const keys = await cache.keys();

        if (url.endsWith('.js')) {
          const jsKey = keys.find((k) => k.url.includes('/assets/') && k.url.endsWith('.js'));
          if (jsKey) {
            const fallback = await cache.match(jsKey);
            if (fallback) return fallback;
          }
        } else if (url.endsWith('.css')) {
          const cssKey = keys.find((k) => k.url.includes('/assets/') && k.url.endsWith('.css'));
          if (cssKey) {
            const fallback = await cache.match(cssKey);
            if (fallback) return fallback;
          }
        }

        return new Response('', { status: 200, statusText: 'Offline Fallback' });
      })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && (event.data === 'skipWaiting' || event.data.type === 'SKIP_WAITING')) {
    self.skipWaiting();
  }
  if (event.data && event.data.type === 'CLEAR_CACHE') {
    caches.keys().then((keys) => {
      return Promise.all(keys.map((k) => caches.delete(k)));
    }).then(() => {
      self.clients.claim();
    });
  }
  if (event.data && event.data.type === 'CHECK_OFFLINE_READY') {
    caches.open(CACHE_NAME).then(async (cache) => {
      const keys = await cache.keys();
      const cachedUrls = keys.map(k => new URL(k.url).pathname);
      const allCached = STATIC_ASSETS.every(asset => cachedUrls.includes(asset));
      event.source.postMessage({ type: 'OFFLINE_READY_STATUS', isReady: allCached });
    });
  }
});
