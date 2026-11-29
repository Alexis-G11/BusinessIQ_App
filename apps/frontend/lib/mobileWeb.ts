import { Platform } from 'react-native';

/**
 * Phone-browser fixes applied once at start-up (web only).
 *
 * - iPhone Safari zooms the whole page in when you tap a text field whose
 *   font is smaller than 16 px, and it stays zoomed afterwards, so numbers and
 *   buttons end up off the edge of the screen. Fields use 16 px on phones and
 *   tablets, which stops that zoom (pinch-to-zoom still works).
 * - Text keeps its size when the phone turns sideways.
 * - The page can never scroll sideways; content must fit the width, and text
 *   fields may shrink to fit beside a button or code picker.
 * - Content stays inside the safe area (no viewport-fit=cover), so the
 *   iPhone notch and home bar never cover a button.
 */
const CSS = `
html, body { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; overflow-x: hidden; max-width: 100%; }
body { overscroll-behavior-x: none; }
@media (max-width: 1024px) {
  input, textarea, select { font-size: 16px !important; }
}
* { -webkit-tap-highlight-color: transparent; }
input, textarea { min-width: 0; max-width: 100%; }
`;

export function applyMobileWebFixes() {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  if (!document.getElementById('biq-mobile-web')) {
    const style = document.createElement('style');
    style.id = 'biq-mobile-web';
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  let meta = document.querySelector('meta[name="viewport"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'viewport');
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', 'width=device-width, initial-scale=1');
}
