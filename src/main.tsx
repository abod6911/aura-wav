import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { isAndroidDevice, isIOSDevice } from './core/audio/deviceAudioPolicy';

if (typeof document !== 'undefined') {
  const rootEl = document.documentElement;
  if (isAndroidDevice()) rootEl.classList.add('android-device');
  if (isIOSDevice()) rootEl.classList.add('ios-device');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
