export const styles = `
:host {
  --sr-accent: #8a4b00;
  --sr-focus: #075d8c;
  --sr-text: #172033;
  --sr-muted: #4b5565;
  --sr-border: #a8b0bd;
  --sr-surface: #ffffff;
  --sr-error: #a31515;
  --sr-success: #176b38;
  display: block;
  color: var(--sr-text);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  line-height: 1.45;
}
* { box-sizing: border-box; }
.widget {
  width: min(100%, 32rem);
  padding: 1rem;
  border: 1px solid var(--sr-border);
  border-radius: 0.75rem;
  background: var(--sr-surface);
}
.summary { margin: 0 0 0.75rem; font-weight: 650; }
.summary[data-empty="true"] { color: var(--sr-muted); font-weight: 500; }
fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
legend { margin-bottom: 0.35rem; padding: 0; font-size: 0.925rem; font-weight: 650; }
.stars { display: flex; flex-wrap: wrap; gap: 0.2rem; }
.rating-input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.star-label {
  display: grid;
  place-items: center;
  width: clamp(2.75rem, 12vw, 3.25rem);
  height: 2.75rem;
  color: #697386;
  border-radius: 0.35rem;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
.star-label[data-active="true"] { color: var(--sr-accent); }
.star-label:hover { background: #f2f4f7; }
.rating-input:focus-visible + .star-label {
  outline: 3px solid var(--sr-focus);
  outline-offset: 2px;
}
.rating-input:disabled + .star-label { cursor: not-allowed; opacity: 0.65; }
svg { width: 2rem; height: 2rem; fill: currentColor; }
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: 0.75rem; margin-top: 0.75rem; }
button {
  min-width: 8.5rem;
  min-height: 2.75rem;
  padding: 0.55rem 1rem;
  border: 2px solid var(--sr-focus);
  border-radius: 0.5rem;
  background: var(--sr-focus);
  color: #ffffff;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}
button:hover:not(:disabled) { background: #064c73; }
button:focus-visible { outline: 3px solid #c05600; outline-offset: 3px; }
button:disabled { border-color: #697386; background: #697386; cursor: not-allowed; }
.message { min-height: 1.4em; margin: 0.65rem 0 0; font-size: 0.9rem; }
.message[data-kind="error"] { color: var(--sr-error); }
.message[data-kind="success"] { color: var(--sr-success); }
.message[data-kind="loading"] { color: var(--sr-muted); }
.hint { margin: 0.35rem 0 0; color: var(--sr-muted); font-size: 0.8rem; }
[hidden] { display: none !important; }
@media (max-width: 22rem) {
  .widget { padding: 0.75rem; }
  .stars { gap: 0; }
  .star-label { width: 2.75rem; }
  button { width: 100%; }
}
@media (prefers-reduced-motion: no-preference) {
  .star-label, button { transition: color 120ms ease, background-color 120ms ease; }
}
@media (forced-colors: active) {
  .star-label[data-active="true"] { color: Highlight; }
  .rating-input:focus-visible + .star-label { outline-color: Highlight; }
}
@media (prefers-color-scheme: dark) {
  :host {
    --sr-accent: #ffca68;
    --sr-focus: #8bd5ff;
    --sr-text: #f3f6fb;
    --sr-muted: #c3ccd9;
    --sr-border: #7d8898;
    --sr-surface: #172033;
    --sr-error: #ffaaaa;
    --sr-success: #8ce0aa;
  }
  .star-label { color: #b5bfcc; }
  .star-label:hover { background: #253149; }
  button { color: #10233a; }
  button:hover:not(:disabled) { background: #b5e5ff; }
  button:disabled { color: #ffffff; }
}
`;
