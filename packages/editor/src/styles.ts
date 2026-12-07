export const EDITOR_WIDGET_STYLES = `
:root {
  color-scheme: light dark;

  --wmd-bg-light: #ffffff;
  --wmd-bg-dark: #16181d;
  --wmd-surface-light: #f6f8fa;
  --wmd-surface-dark: #1f232b;
  --wmd-text-light: #1a1d24;
  --wmd-text-dark: #eceff4;
  --wmd-muted-light: #59636e;
  --wmd-muted-dark: #9aa5b4;
  --wmd-border-light: #d0d7de;
  --wmd-border-dark: #343b48;
  --wmd-accent-light: #0b57d0;
  --wmd-accent-dark: #7cacf8;
  --wmd-accent-fg-light: #ffffff;
  --wmd-accent-fg-dark: #081c3a;
  --wmd-danger-light: #b3261e;
  --wmd-danger-dark: #f28b82;
  --wmd-warn-bg-light: #fff8e1;
  --wmd-warn-bg-dark: #33290b;
  --wmd-warn-border-light: #e0a800;
  --wmd-warn-border-dark: #b38600;
  --wmd-conflict-bg-light: #fdecea;
  --wmd-conflict-bg-dark: #3b1818;

  --wmd-bg: var(--color-background-primary, var(--wmd-bg-light));
  --wmd-surface: var(--color-background-secondary, var(--wmd-surface-light));
  --wmd-text: var(--color-text-primary, var(--wmd-text-light));
  --wmd-muted: var(--color-text-secondary, var(--wmd-muted-light));
  --wmd-border: var(--color-border-primary, var(--wmd-border-light));
  --wmd-accent: var(--wmd-accent-light);
  --wmd-accent-fg: var(--wmd-accent-fg-light);
  --wmd-danger: var(--color-text-danger, var(--wmd-danger-light));
  --wmd-warn-bg: var(--wmd-warn-bg-light);
  --wmd-warn-border: var(--wmd-warn-border-light);
  --wmd-conflict-bg: var(--wmd-conflict-bg-light);

  @media (prefers-color-scheme: dark) {
    --wmd-bg: var(--color-background-primary, var(--wmd-bg-dark));
    --wmd-surface: var(--color-background-secondary, var(--wmd-surface-dark));
    --wmd-text: var(--color-text-primary, var(--wmd-text-dark));
    --wmd-muted: var(--color-text-secondary, var(--wmd-muted-dark));
    --wmd-border: var(--color-border-primary, var(--wmd-border-dark));
    --wmd-accent: var(--wmd-accent-dark);
    --wmd-accent-fg: var(--wmd-accent-fg-dark);
    --wmd-danger: var(--color-text-danger, var(--wmd-danger-dark));
    --wmd-warn-bg: var(--wmd-warn-bg-dark);
    --wmd-warn-border: var(--wmd-warn-border-dark);
    --wmd-conflict-bg: var(--wmd-conflict-bg-dark);
  }

  @supports (color: light-dark(white, black)) {
    --wmd-bg: var(--color-background-primary, light-dark(var(--wmd-bg-light), var(--wmd-bg-dark)));
    --wmd-surface: var(--color-background-secondary, light-dark(var(--wmd-surface-light), var(--wmd-surface-dark)));
    --wmd-text: var(--color-text-primary, light-dark(var(--wmd-text-light), var(--wmd-text-dark)));
    --wmd-muted: var(--color-text-secondary, light-dark(var(--wmd-muted-light), var(--wmd-muted-dark)));
    --wmd-border: var(--color-border-primary, light-dark(var(--wmd-border-light), var(--wmd-border-dark)));
    --wmd-accent: light-dark(var(--wmd-accent-light), var(--wmd-accent-dark));
    --wmd-accent-fg: light-dark(var(--wmd-accent-fg-light), var(--wmd-accent-fg-dark));
    --wmd-danger: var(--color-text-danger, light-dark(var(--wmd-danger-light), var(--wmd-danger-dark)));
    --wmd-warn-bg: light-dark(var(--wmd-warn-bg-light), var(--wmd-warn-bg-dark));
    --wmd-warn-border: light-dark(var(--wmd-warn-border-light), var(--wmd-warn-border-dark));
    --wmd-conflict-bg: light-dark(var(--wmd-conflict-bg-light), var(--wmd-conflict-bg-dark));
  }
}

html[data-theme="light"] {
  color-scheme: light;
}

html[data-theme="dark"] {
  color-scheme: dark;
}

.wmd-shell {
  display: flex;
  flex-direction: column;
  min-block-size: 260px;
  background: var(--wmd-bg);
  color: var(--wmd-text);
  font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  border: 1px solid var(--wmd-border);
  border-radius: 8px;
  box-sizing: border-box;
}

.wmd-shell *,
.wmd-shell *::before,
.wmd-shell *::after {
  box-sizing: border-box;
}

.wmd-shell [hidden]:not([hidden="until-found"]) {
  display: none !important;
}

.wmd-shell :where(button, select, textarea, a):focus-visible {
  outline: 2px solid var(--wmd-accent);
  outline-offset: 2px;
}

.wmd-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 10px 14px;
  background: var(--wmd-surface);
  border-block-end: 1px solid var(--wmd-border);
  border-start-start-radius: 8px;
  border-start-end-radius: 8px;
}

.wmd-title-group {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-inline-size: 0;
  flex: 1 1 200px;
}

.wmd-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wmd-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 0.78rem;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--wmd-border);
  background: var(--wmd-bg);
  color: var(--wmd-muted);
  white-space: nowrap;
}

.wmd-status-pill[data-state="unsaved"],
.wmd-status-pill[data-state="saving"] {
  border-color: var(--wmd-accent);
  color: var(--wmd-accent);
}

.wmd-status-pill[data-state="error"],
.wmd-status-pill[data-state="conflict"] {
  border-color: var(--wmd-danger);
  color: var(--wmd-danger);
}

.wmd-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.wmd-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-inline-size: 28px;
  min-block-size: 28px;
  padding: 4px 10px;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 500;
  border-radius: 6px;
  border: 1px solid var(--wmd-border);
  background: var(--wmd-bg);
  color: var(--wmd-text);
  cursor: pointer;
}

@media (pointer: coarse) {
  .wmd-btn {
    min-inline-size: 36px;
    min-block-size: 36px;
  }
}

@media (hover: hover) {
  .wmd-btn:hover:not([aria-disabled="true"]) {
    border-color: var(--wmd-accent);
  }
}

.wmd-btn-primary {
  background: var(--wmd-accent);
  color: var(--wmd-accent-fg);
  border-color: var(--wmd-accent);
}

.wmd-btn[aria-disabled="true"] {
  opacity: 0.55;
  cursor: not-allowed;
}

.wmd-banner {
  padding: 8px 14px;
  font-size: 0.84rem;
  line-height: 1.4;
  border-block-end: 1px solid var(--wmd-warn-border);
  background: var(--wmd-warn-bg);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wmd-banner[data-kind="conflict"],
.wmd-banner[data-kind="error"] {
  background: var(--wmd-conflict-bg);
  border-block-end-color: var(--wmd-danger);
}

.wmd-banner[hidden] {
  display: none;
}

.wmd-subbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 14px;
  border-block-end: 1px solid var(--wmd-border);
  background: var(--wmd-surface);
}

.wmd-tablist {
  display: flex;
  overflow-x: auto;
  gap: 4px;
}

.wmd-tab {
  position: relative;
  flex: none;
  min-inline-size: 28px;
  min-block-size: 34px;
  padding: 6px 12px;
  font: inherit;
  font-size: 0.84rem;
  font-weight: 500;
  border: none;
  background: transparent;
  color: var(--wmd-muted);
  cursor: pointer;
}

.wmd-tab[aria-selected="true"] {
  color: var(--wmd-accent);
}

.wmd-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  border-block-end: 3px solid var(--wmd-accent);
}

.wmd-tab[aria-disabled="true"] {
  opacity: 0.5;
  cursor: not-allowed;
}

.wmd-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 6px 14px;
  border-block-end: 1px solid var(--wmd-border);
  background: var(--wmd-bg);
}

.wmd-toolbar[hidden] {
  display: none;
}

.wmd-toolbar-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.wmd-toolbar-sep {
  inline-size: 0;
  block-size: 18px;
  border-inline-start: 1px solid var(--wmd-border);
  margin-inline: 4px;
}

.wmd-tool-btn {
  min-inline-size: 28px;
  min-block-size: 28px;
  padding: 3px 7px;
  font: inherit;
  font-size: 0.78rem;
  font-weight: 600;
  border-radius: 4px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--wmd-text);
  cursor: pointer;
}

.wmd-tool-btn[aria-pressed="true"] {
  background: var(--wmd-surface);
  border-color: var(--wmd-accent);
  color: var(--wmd-accent);
}

@media (hover: hover) {
  .wmd-tool-btn:hover {
    background: var(--wmd-surface);
    border-color: var(--wmd-border);
  }
}

.wmd-panels {
  display: grid;
  flex: 1 1 auto;
  min-block-size: 220px;
}

.wmd-tabpanel {
  grid-area: 1 / 1;
  min-inline-size: 0;
}

.wmd-tabpanel[hidden="until-found"] {
  pointer-events: none;
}

.wmd-visual-wrap {
  padding: 12px 16px;
  min-block-size: 220px;
}

.wmd-visual-wrap .milkdown .ProseMirror {
  padding: 8px 4px;
  min-block-size: 180px;
  outline: none;
}

.wmd-source-wrap {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  block-size: 100%;
  min-block-size: 220px;
}

.wmd-source-textarea {
  flex: 1 1 auto;
  inline-size: 100%;
  min-block-size: 200px;
  padding: 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: max(0.9rem, 14px);
  line-height: 1.5;
  color: var(--wmd-text);
  background: var(--wmd-bg);
  border: 1px solid var(--wmd-border);
  border-radius: 6px;
  resize: vertical;
}

.wmd-copy-fallback {
  padding: 10px 14px;
  border-block-start: 1px solid var(--wmd-border);
  background: var(--wmd-surface);
}

.wmd-copy-fallback[hidden] {
  display: none;
}

.wmd-copy-fallback-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-block-end: 6px;
  font-size: 0.82rem;
}

.wmd-copy-fallback textarea {
  inline-size: 100%;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
  font-size: 0.82rem;
  padding: 8px;
  border: 1px solid var(--wmd-border);
  border-radius: 4px;
  background: var(--wmd-bg);
  color: var(--wmd-text);
}

.wmd-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 8px 14px;
  font-size: 0.78rem;
  color: var(--wmd-muted);
  background: var(--wmd-surface);
  border-block-start: 1px solid var(--wmd-border);
  border-end-start-radius: 8px;
  border-end-end-radius: 8px;
}

.wmd-sr-live {
  position: absolute;
  clip-path: inset(50%);
  overflow: hidden;
  inline-size: 1px;
  block-size: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  white-space: nowrap;
}

/* Native <dialog> styling per Modern Web Guidance */
dialog.wmd-dialog:modal {
  overscroll-behavior: contain;
  max-inline-size: min(440px, calc(100vw - 32px));
  padding: 18px 20px;
  border: 1px solid var(--wmd-border);
  border-radius: 10px;
  background: var(--wmd-bg);
  color: var(--wmd-text);
}

dialog.wmd-dialog::backdrop {
  overflow: hidden;
  overscroll-behavior: contain;
  background: rgb(0 0 0 / 0.45);
}

.wmd-dialog h1 {
  margin: 0 0 8px;
  font-size: 1.05rem;
}

.wmd-dialog p {
  margin: 0 0 16px;
  font-size: 0.88rem;
  line-height: 1.45;
  color: var(--wmd-muted);
}

.wmd-dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
`;
