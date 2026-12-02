// Local dev/preview servers now serve ../Liked_Songs directly via Vite middleware
// so dist/ stays lightweight (~15MB) for Android Capacitor APK and GitHub Pages.
console.log('[Build] Skipping dist/songs junction (served via middleware in dev; HuggingFace CDN in prod/APK)');
