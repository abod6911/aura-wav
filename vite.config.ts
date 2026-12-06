import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { handleStreamRequest } from './src/server/streamMiddleware.js';

function serveLocalSongsMiddleware(req: any, res: any, next: any) {
  try {
    const reqUrl = (req.url || '').split('?')[0];
    const relName = decodeURIComponent(reqUrl.replace(/^\/+/, ''));
    if (!relName) return next();
    const songsDir = path.resolve(__dirname, '../Liked_Songs');
    const filePath = path.resolve(songsDir, relName);
    if (!filePath.startsWith(songsDir + path.sep) || !fs.existsSync(filePath)) {
      return next();
    }
    const stat = fs.statSync(filePath);
    const total = stat.size;
    const range = req.headers.range;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', filePath.endsWith('.m4a') ? 'audio/mp4' : 'audio/mpeg');
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10) || 0;
      const end = parts[1] ? Math.min(parseInt(parts[1], 10), total - 1) : total - 1;
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', end - start + 1);
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.statusCode = 200;
      res.setHeader('Content-Length', total);
      fs.createReadStream(filePath).pipe(res);
    }
  } catch {
    next();
  }
}

function audioStreamingPlugin() {
  return {
    name: 'audio-streaming-plugin',
    configureServer(server: any) {
      server.middlewares.use('/api/stream', (req: any, res: any) => {
        handleStreamRequest(req, res);
      });
      server.middlewares.use('/songs', serveLocalSongsMiddleware);
    },
    configurePreviewServer(server: any) {
      server.middlewares.use('/api/stream', (req: any, res: any) => {
        handleStreamRequest(req, res);
      });
      server.middlewares.use('/songs', serveLocalSongsMiddleware);
    },
  };
}

function normalizeViteBasePath(rawBase?: string): string {
  const trimmed = (rawBase || '').trim();
  if (!trimmed || trimmed === '.' || trimmed === './') {
    return './';
  }
  const clean = trimmed.replace(/^\/+|\/+$/g, '');
  return clean ? `/${clean}/` : '/';
}

// https://vite.dev/config/
export default defineConfig({
  base: normalizeViteBasePath(process.env.VITE_BASE_PATH),
  plugins: [react(), audioStreamingPlugin()],
  server: {
    host: true,
    port: 5173,
    cors: true,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    },
  },
  preview: {
    host: true,
    port: 5173,
    cors: true,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    },
  },
  build: {
    emptyOutDir: true,
    rollupOptions: {
      external: ['react-native-fs'],
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/hls.js')) {
            return 'vendor-hls';
          }
          if (id.includes('node_modules/framer-motion')) {
            return 'vendor-framer';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'vendor-icons';
          }
          if (id.includes('node_modules/dexie')) {
            return 'vendor-dexie';
          }
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
            return 'vendor-react';
          }
        },
      },
    },
  },
});
