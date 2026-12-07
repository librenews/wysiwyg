import {
  MAX_MARKDOWN_BYTES,
  type DocumentAdapter,
  type MarkdownDocument
} from "@wysiwyg-md/document-protocol";
import {
  CrepeVisualSurface,
  type ActiveFormatState,
  type FormattingAction
} from "./crepe-surface.js";
import {
  applyLineEndingStyle,
  computeDocumentMetrics,
  detectLineEndingStyle,
  inspectMarkdownCompatibility
} from "./fidelity.js";
import {
  EditorStateMachine,
  type EditorMachineSnapshot
} from "./state-machine.js";
import { EDITOR_WIDGET_STYLES } from "./styles.js";

export type EditorMode = "visual" | "source";

export interface EditorHostCapabilities {
  canFullscreen?: boolean;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => Promise<boolean> | boolean;
  onOpenExternalLink?: (url: string) => Promise<void> | void;
}

export interface WysiwygMarkdownEditorOptions {
  container: HTMLElement;
  adapter: DocumentAdapter;
  initialDocument?: MarkdownDocument;
  autosaveDelayMs?: number;
  maxMarkdownBytes?: number;
  hostCapabilities?: EditorHostCapabilities;
}

let styleInjected = false;
function ensureStylesInjected(doc: Document): void {
  if (styleInjected && doc.getElementById("wmd-editor-styles")) return;
  const styleEl = doc.createElement("style");
  styleEl.id = "wmd-editor-styles";
  styleEl.textContent = EDITOR_WIDGET_STYLES;
  doc.head.append(styleEl);
  styleInjected = true;
}

function installRovingFocusgroupFallback(bar: HTMLElement, selector: string): void {
  if ("focusGroup" in HTMLElement.prototype) return;
  const getItems = () => Array.from(bar.querySelectorAll<HTMLElement>(selector));
  const initial = getItems();
  initial.forEach((el, idx) => {
    el.tabIndex = idx === 0 ? 0 : -1;
  });

  bar.addEventListener("focusin", (e) => {
    const items = getItems();
    const target = e.target as HTMLElement;
    if (items.includes(target)) {
      items.forEach((el) => {
        el.tabIndex = el === target ? 0 : -1;
      });
    }
  });

  bar.addEventListener("keydown", (e) => {
    const items = getItems();
    if (items.length === 0) return;
    const currentIdx = items.indexOf(document.activeElement as HTMLElement);
    if (currentIdx === -1) return;

    const rtl = getComputedStyle(bar).direction === "rtl";
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") {
      nextIdx = (currentIdx + (rtl ? -1 : 1) + items.length) % items.length;
    } else if (e.key === "ArrowLeft") {
      nextIdx = (currentIdx + (rtl ? 1 : -1) + items.length) % items.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = items.length - 1;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const target = items[nextIdx]!;
      items.forEach((el) => {
        el.tabIndex = el === target ? 0 : -1;
      });
      target.focus();
    }
  });
}

export class WysiwygMarkdownEditor {
  private readonly container: HTMLElement;
  private readonly machine: EditorStateMachine;
  private hostCapabilities: EditorHostCapabilities;
  private readonly maxMarkdownBytes: number;

  private mode: EditorMode = "visual";
  private visualBlockedReasons: string[] = [];
  private lineEndingStyle: "\r\n" | "\n" = "\n";
  private visualSurface: CrepeVisualSurface | null = null;
  private visualOutOfSync = false;
  private suppressSourceInput = false;
  private lastLiveAnnouncement = "";
  private unsubscribeMachine: (() => void) | null = null;
  private readonly boundKeydown: (e: KeyboardEvent) => void;

  // DOM Elements
  private shellEl!: HTMLElement;
  private titleEl!: HTMLHeadingElement;
  private statusPillEl!: HTMLElement;
  private saveBtn!: HTMLButtonElement;
  private refreshBtn!: HTMLButtonElement;
  private copyBtn!: HTMLButtonElement;
  private fullscreenBtn!: HTMLButtonElement;
  private bannerEl!: HTMLElement;
  private bannerTextEl!: HTMLElement;
  private bannerActionsEl!: HTMLElement;
  private visualTabBtn!: HTMLButtonElement;
  private sourceTabBtn!: HTMLButtonElement;
  private toolbarEl!: HTMLElement;
  private toolbarButtons = new Map<FormattingAction, HTMLButtonElement>();
  private visualPanelEl!: HTMLElement;
  private visualMountEl!: HTMLElement;
  private sourcePanelEl!: HTMLElement;
  private sourceTextarea!: HTMLTextAreaElement;
  private copyFallbackEl!: HTMLElement;
  private copyFallbackTextarea!: HTMLTextAreaElement;
  private footerStatsEl!: HTMLElement;
  private footerRevEl!: HTMLElement;
  private liveRegionEl!: HTMLElement;
  private confirmDialogEl!: HTMLDialogElement;
  private confirmTitleEl!: HTMLHeadingElement;
  private confirmMessageEl!: HTMLParagraphElement;
  private confirmActionsEl!: HTMLElement;

  constructor(options: WysiwygMarkdownEditorOptions) {
    this.container = options.container;
    this.maxMarkdownBytes = options.maxMarkdownBytes ?? MAX_MARKDOWN_BYTES;
    this.hostCapabilities = options.hostCapabilities ?? {};
    this.machine = new EditorStateMachine({
      adapter: options.adapter,
      autosaveDelayMs: options.autosaveDelayMs ?? 1000,
      maxMarkdownBytes: this.maxMarkdownBytes
    });

    ensureStylesInjected(this.container.ownerDocument);
    this.buildDom();

    this.boundKeydown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void this.saveNow();
      }
    };
    this.shellEl.addEventListener("keydown", this.boundKeydown);

    this.unsubscribeMachine = this.machine.subscribe((snap) => {
      this.renderSnapshot(snap);
    });

    if (options.initialDocument) {
      void this.setDocument(options.initialDocument);
    }
  }

  getStateMachine(): EditorStateMachine {
    return this.machine;
  }

  getMode(): EditorMode {
    return this.mode;
  }

  getCurrentMarkdown(): string {
    return this.machine.getSnapshot().draftMarkdown;
  }

  updateHostCapabilities(next: EditorHostCapabilities): void {
    this.hostCapabilities = { ...this.hostCapabilities, ...next };
    this.syncFullscreenButton();
  }

  async setDocument(doc: MarkdownDocument): Promise<void> {
    this.lineEndingStyle = detectLineEndingStyle(doc.markdown);
    this.machine.loadInitial(doc);
    await this.initializeSurfacesForMarkdown(doc.markdown);
  }

  async loadDocumentById(id: string): Promise<boolean> {
    const ok = await this.machine.loadById(id);
    if (ok) {
      const md = this.machine.getSnapshot().committedMarkdown;
      this.lineEndingStyle = detectLineEndingStyle(md);
      await this.initializeSurfacesForMarkdown(md);
    }
    return ok;
  }

  async saveNow(): Promise<boolean> {
    if (this.mode === "visual" && this.visualSurface) {
      const liveMd = this.visualSurface.getMarkdown();
      this.machine.updateDraft(liveMd);
    }
    const ok = await this.machine.saveNow();
    if (ok) {
      this.announce(`Saved revision ${this.machine.getSnapshot().revision}`);
    }
    return ok;
  }

  async requestRefresh(): Promise<void> {
    const snap = this.machine.getSnapshot();
    if (!snap.isDirty && snap.status !== "conflict") {
      await this.performConfirmedRefresh();
      return;
    }

    this.openConfirmDialog({
      title: "Unsaved local changes",
      message:
        "You have unsaved edits in this editor. Choose whether to save your draft first, copy your Markdown, or discard local changes and reload the server version.",
      actions: [
        { label: "Cancel", value: "cancel", safeDefault: true },
        ...(snap.status !== "conflict"
          ? [{ label: "Save & Refresh", value: "save_refresh", primary: true }]
          : []),
        { label: "Copy Draft", value: "copy" },
        { label: "Discard & Reload", value: "discard" }
      ],
      onChoice: async (choice) => {
        if (choice === "save_refresh") {
          const saved = await this.saveNow();
          if (saved) {
            await this.performConfirmedRefresh();
          }
        } else if (choice === "copy") {
          await this.copyMarkdown();
        } else if (choice === "discard") {
          await this.performConfirmedRefresh();
        }
      }
    });
  }

  async switchMode(targetMode: EditorMode): Promise<boolean> {
    if (targetMode === this.mode) return true;

    const currentMarkdown = this.machine.getSnapshot().draftMarkdown;
    if (targetMode === "visual") {
      const compat = inspectMarkdownCompatibility(currentMarkdown);
      this.visualBlockedReasons = compat.reasons;
      if (!compat.visualSupported) {
        this.syncCompatibilityUi();
        this.announce("Visual mode unavailable for unsupported Markdown syntax");
        return false;
      }

      this.mode = "visual";
      this.applyTabVisibility();
      if (!this.visualSurface) {
        await this.mountVisualSurface(currentMarkdown);
      } else if (this.visualOutOfSync) {
        await this.visualSurface.resetMarkdown(currentMarkdown);
        this.visualOutOfSync = false;
      }
      return true;
    }

    // Switching from Visual -> Source
    if (this.visualSurface) {
      const latestVisualMd = this.visualSurface.getMarkdown();
      if (latestVisualMd !== currentMarkdown) {
        this.machine.updateDraft(latestVisualMd);
      }
    }
    this.mode = "source";
    this.syncSourceTextarea(this.machine.getSnapshot().draftMarkdown);
    this.applyTabVisibility();
    return true;
  }

  async copyMarkdown(): Promise<boolean> {
    const markdown =
      this.mode === "visual" && this.visualSurface
        ? this.visualSurface.getMarkdown()
        : this.machine.getSnapshot().draftMarkdown;

    try {
      const clipboard = this.container.ownerDocument.defaultView?.navigator?.clipboard;
      if (!clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await clipboard.writeText(markdown);
      this.copyFallbackEl.hidden = true;
      this.announce("Markdown copied to clipboard");
      return true;
    } catch {
      this.showCopyFallback(markdown);
      this.announce("Clipboard unavailable — raw Markdown selected for manual copy");
      return false;
    }
  }

  async flushForTeardown(): Promise<void> {
    await this.machine.flushForTeardown();
  }

  async destroy(): Promise<void> {
    this.shellEl.removeEventListener("keydown", this.boundKeydown);
    this.unsubscribeMachine?.();
    this.machine.destroy();
    if (this.visualSurface) {
      await this.visualSurface.destroy();
      this.visualSurface = null;
    }
    this.container.replaceChildren();
  }

  private async performConfirmedRefresh(): Promise<void> {
    const res = await this.machine.refresh({ discardLocalChanges: true });
    if (res.refreshed) {
      const md = this.machine.getSnapshot().committedMarkdown;
      this.lineEndingStyle = detectLineEndingStyle(md);
      await this.initializeSurfacesForMarkdown(md);
      this.announce(`Reloaded revision ${this.machine.getSnapshot().revision}`);
    }
  }

  private async initializeSurfacesForMarkdown(markdown: string): Promise<void> {
    this.syncSourceTextarea(markdown);
    const compat = inspectMarkdownCompatibility(markdown);
    this.visualBlockedReasons = compat.reasons;

    if (!compat.visualSupported) {
      if (this.visualSurface) {
        await this.visualSurface.destroy();
        this.visualSurface = null;
      }
      this.mode = "source";
      this.syncCompatibilityUi();
      this.applyTabVisibility();
      return;
    }

    this.syncCompatibilityUi();
    if (this.mode === "visual") {
      await this.mountVisualSurface(markdown);
      this.visualOutOfSync = false;
    } else {
      this.visualOutOfSync = true;
    }
    this.applyTabVisibility();
  }

  private async mountVisualSurface(markdown: string): Promise<void> {
    if (this.visualSurface) {
      await this.visualSurface.resetMarkdown(markdown);
      return;
    }
    this.visualSurface = new CrepeVisualSurface({
      root: this.visualMountEl,
      initialMarkdown: markdown,
      onUserMarkdownChange: (nextMd) => {
        this.visualOutOfSync = false;
        this.machine.updateDraft(nextMd);
        this.syncSourceTextarea(nextMd);
      },
      onFormatStateChange: (fmt) => {
        this.updateToolbarPressedState(fmt);
      },
      onOpenExternalLink: (url) => {
        void this.hostCapabilities.onOpenExternalLink?.(url);
      },
      onBlockedLink: () => {
        this.announce("Blocked unsafe link scheme");
      },
      onCopyLink: (url) => {
        const clipboard = this.container.ownerDocument.defaultView?.navigator?.clipboard;
        if (clipboard?.writeText) {
          void clipboard.writeText(url).catch(() => this.showCopyFallback(url));
        } else {
          this.showCopyFallback(url);
        }
      }
    });
    await this.visualSurface.mount();
  }

  private syncSourceTextarea(markdown: string): void {
    this.suppressSourceInput = true;
    this.sourceTextarea.value = markdown;
    this.suppressSourceInput = false;
  }

  private showCopyFallback(text: string): void {
    this.copyFallbackEl.hidden = false;
    this.copyFallbackTextarea.value = text;
    this.copyFallbackTextarea.focus();
    this.copyFallbackTextarea.select();
  }

  private announce(msg: string): void {
    let text = msg;
    if (text === this.lastLiveAnnouncement) {
      text += "\u00A0";
    }
    this.lastLiveAnnouncement = text;
    this.liveRegionEl.textContent = text;
  }

  private buildDom(): void {
    const doc = this.container.ownerDocument;
    this.container.replaceChildren();

    this.shellEl = doc.createElement("div");
    this.shellEl.className = "wmd-shell";
    this.shellEl.dataset.testid = "wmd-shell";

    // 1. Header
    const header = doc.createElement("header");
    header.className = "wmd-header";

    const titleGroup = doc.createElement("div");
    titleGroup.className = "wmd-title-group";

    this.titleEl = doc.createElement("h1");
    this.titleEl.className = "wmd-title";
    this.titleEl.dataset.testid = "wmd-doc-title";
    this.titleEl.textContent = "Loading document…";

    this.statusPillEl = doc.createElement("span");
    this.statusPillEl.className = "wmd-status-pill";
    this.statusPillEl.dataset.testid = "wmd-save-status";
    this.statusPillEl.textContent = "Loading…";

    titleGroup.append(this.titleEl, this.statusPillEl);

    const actions = doc.createElement("div");
    actions.className = "wmd-actions";

    this.saveBtn = this.makeButton("Save", "wmd-btn wmd-btn-primary", "wmd-save-btn", () => {
      if (this.saveBtn.getAttribute("aria-disabled") === "true") return;
      void this.saveNow();
    });

    this.refreshBtn = this.makeButton("Refresh", "wmd-btn", "wmd-refresh-btn", () => {
      void this.requestRefresh();
    });

    this.copyBtn = this.makeButton("Copy Markdown", "wmd-btn", "wmd-copy-btn", () => {
      void this.copyMarkdown();
    });

    this.fullscreenBtn = this.makeButton("Fullscreen", "wmd-btn", "wmd-fullscreen-btn", async () => {
      if (!this.hostCapabilities.onToggleFullscreen) return;
      const isFs = await this.hostCapabilities.onToggleFullscreen();
      this.hostCapabilities.isFullscreen = isFs;
      this.syncFullscreenButton();
    });

    actions.append(this.saveBtn, this.refreshBtn, this.copyBtn, this.fullscreenBtn);
    header.append(titleGroup, actions);

    // 2. Status/Compatibility/Conflict Banner
    this.bannerEl = doc.createElement("div");
    this.bannerEl.className = "wmd-banner";
    this.bannerEl.dataset.testid = "wmd-banner";
    this.bannerEl.hidden = true;

    this.bannerTextEl = doc.createElement("span");
    this.bannerTextEl.dataset.testid = "wmd-banner-text";
    this.bannerActionsEl = doc.createElement("div");
    this.bannerActionsEl.className = "wmd-actions";
    this.bannerEl.append(this.bannerTextEl, this.bannerActionsEl);

    // 3. Visual / Source Tab Bar
    const subbar = doc.createElement("div");
    subbar.className = "wmd-subbar";

    const tablist = doc.createElement("div");
    tablist.className = "wmd-tablist";
    tablist.setAttribute("role", "tablist");
    tablist.setAttribute("focusgroup", "tablist nomemory");
    tablist.setAttribute("aria-label", "Editor view mode");

    this.visualTabBtn = doc.createElement("button");
    this.visualTabBtn.type = "button";
    this.visualTabBtn.id = "wmd-tab-visual";
    this.visualTabBtn.className = "wmd-tab";
    this.visualTabBtn.setAttribute("role", "tab");
    this.visualTabBtn.setAttribute("aria-selected", "true");
    this.visualTabBtn.setAttribute("focusgroupstart", "");
    this.visualTabBtn.dataset.testid = "wmd-tab-visual";
    this.visualTabBtn.textContent = "Visual";
    this.visualTabBtn.addEventListener("click", () => {
      if (this.visualTabBtn.getAttribute("aria-disabled") === "true") return;
      void this.switchMode("visual");
    });

    this.sourceTabBtn = doc.createElement("button");
    this.sourceTabBtn.type = "button";
    this.sourceTabBtn.id = "wmd-tab-source";
    this.sourceTabBtn.className = "wmd-tab";
    this.sourceTabBtn.setAttribute("role", "tab");
    this.sourceTabBtn.setAttribute("aria-selected", "false");
    this.sourceTabBtn.dataset.testid = "wmd-tab-source";
    this.sourceTabBtn.textContent = "Source";
    this.sourceTabBtn.addEventListener("click", () => {
      void this.switchMode("source");
    });

    tablist.append(this.visualTabBtn, this.sourceTabBtn);
    installRovingFocusgroupFallback(tablist, '[role="tab"]');
    subbar.append(tablist);

    // 4. Accessible Formatting Toolbar
    this.toolbarEl = this.buildFormattingToolbar(doc);

    // 5. Tab Panels
    const panels = doc.createElement("main");
    panels.className = "wmd-panels";

    this.visualPanelEl = doc.createElement("div");
    this.visualPanelEl.className = "wmd-tabpanel";
    this.visualPanelEl.setAttribute("role", "tabpanel");
    this.visualPanelEl.setAttribute("aria-labelledby", "wmd-tab-visual");
    this.visualPanelEl.dataset.testid = "wmd-panel-visual";

    this.visualMountEl = doc.createElement("div");
    this.visualMountEl.className = "wmd-visual-wrap";
    this.visualMountEl.dataset.testid = "wmd-visual-editor";
    this.visualPanelEl.append(this.visualMountEl);

    this.sourcePanelEl = doc.createElement("div");
    this.sourcePanelEl.className = "wmd-tabpanel";
    this.sourcePanelEl.setAttribute("role", "tabpanel");
    this.sourcePanelEl.setAttribute("aria-labelledby", "wmd-tab-source");
    this.sourcePanelEl.setAttribute("hidden", "until-found");
    this.sourcePanelEl.dataset.testid = "wmd-panel-source";
    this.sourcePanelEl.addEventListener("beforematch", () => {
      void this.switchMode("source");
    });

    const sourceWrap = doc.createElement("div");
    sourceWrap.className = "wmd-source-wrap";
    const sourceLabel = doc.createElement("label");
    sourceLabel.htmlFor = "wmd-source-textarea";
    sourceLabel.className = "wmd-sr-live";
    sourceLabel.textContent = "Raw Markdown source";

    this.sourceTextarea = doc.createElement("textarea");
    this.sourceTextarea.id = "wmd-source-textarea";
    this.sourceTextarea.className = "wmd-source-textarea";
    this.sourceTextarea.dataset.testid = "wmd-source-textarea";
    this.sourceTextarea.spellcheck = true;
    this.sourceTextarea.addEventListener("input", () => {
      if (this.suppressSourceInput) return;
      const rawValue = applyLineEndingStyle(this.sourceTextarea.value, this.lineEndingStyle);
      this.visualOutOfSync = true;
      this.machine.updateDraft(rawValue);

      // Re-evaluate whether unsupported constructs were added/removed in Source Mode
      const compat = inspectMarkdownCompatibility(rawValue);
      this.visualBlockedReasons = compat.reasons;
      this.syncCompatibilityUi();
    });

    sourceWrap.append(sourceLabel, this.sourceTextarea);
    this.sourcePanelEl.append(sourceWrap);
    panels.append(this.visualPanelEl, this.sourcePanelEl);

    // 6. Selectable Copy Fallback Panel
    this.copyFallbackEl = doc.createElement("section");
    this.copyFallbackEl.className = "wmd-copy-fallback";
    this.copyFallbackEl.dataset.testid = "wmd-copy-fallback";
    this.copyFallbackEl.hidden = true;

    const fbHeader = doc.createElement("div");
    fbHeader.className = "wmd-copy-fallback-header";
    const fbLabel = doc.createElement("label");
    fbLabel.htmlFor = "wmd-copy-fallback-textarea";
    fbLabel.textContent = "Clipboard access unavailable — press Cmd/Ctrl+C to copy raw Markdown:";
    const fbClose = this.makeButton("Dismiss", "wmd-btn", "wmd-copy-fallback-close", () => {
      this.copyFallbackEl.hidden = true;
    });
    fbHeader.append(fbLabel, fbClose);

    this.copyFallbackTextarea = doc.createElement("textarea");
    this.copyFallbackTextarea.id = "wmd-copy-fallback-textarea";
    this.copyFallbackTextarea.dataset.testid = "wmd-copy-fallback-textarea";
    this.copyFallbackTextarea.readOnly = true;
    this.copyFallbackTextarea.rows = 5;
    this.copyFallbackEl.append(fbHeader, this.copyFallbackTextarea);

    // 7. Footer
    const footer = doc.createElement("footer");
    footer.className = "wmd-footer";
    this.footerStatsEl = doc.createElement("span");
    this.footerStatsEl.dataset.testid = "wmd-word-count";
    this.footerStatsEl.textContent = "0 words · 0 B";
    this.footerRevEl = doc.createElement("span");
    this.footerRevEl.dataset.testid = "wmd-revision";
    this.footerRevEl.textContent = "Revision —";
    footer.append(this.footerStatsEl, this.footerRevEl);

    // 8. Polite screen-reader live region
    this.liveRegionEl = doc.createElement("p");
    this.liveRegionEl.className = "wmd-sr-live";
    this.liveRegionEl.setAttribute("role", "status");
    this.liveRegionEl.setAttribute("aria-live", "polite");

    // 9. Native modal <dialog> for confirmations (no role="dialog" / aria-modal per Modern Web Guidance)
    this.confirmDialogEl = doc.createElement("dialog");
    this.confirmDialogEl.className = "wmd-dialog";
    this.confirmDialogEl.dataset.testid = "wmd-confirm-dialog";
    this.confirmDialogEl.setAttribute("aria-labelledby", "wmd-confirm-title");

    this.confirmTitleEl = doc.createElement("h1");
    this.confirmTitleEl.id = "wmd-confirm-title";
    this.confirmMessageEl = doc.createElement("p");
    this.confirmActionsEl = doc.createElement("div");
    this.confirmActionsEl.className = "wmd-dialog-actions";
    this.confirmDialogEl.append(this.confirmTitleEl, this.confirmMessageEl, this.confirmActionsEl);

    this.shellEl.append(
      header,
      this.bannerEl,
      subbar,
      this.toolbarEl,
      panels,
      this.copyFallbackEl,
      footer,
      this.liveRegionEl,
      this.confirmDialogEl
    );

    this.container.append(this.shellEl);
    this.syncFullscreenButton();
  }

  private buildFormattingToolbar(doc: Document): HTMLElement {
    const bar = doc.createElement("div");
    bar.className = "wmd-toolbar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("focusgroup", "toolbar wrap");
    bar.setAttribute("aria-label", "Markdown formatting");
    bar.dataset.testid = "wmd-toolbar";

    const groups: Array<{
      label: string;
      items: Array<{ action: FormattingAction; text: string; ariaLabel: string; toggle?: boolean }>;
    }> = [
      {
        label: "Headings",
        items: [
          { action: "paragraph", text: "P", ariaLabel: "Paragraph", toggle: true },
          { action: "h1", text: "H1", ariaLabel: "Heading 1", toggle: true },
          { action: "h2", text: "H2", ariaLabel: "Heading 2", toggle: true },
          { action: "h3", text: "H3", ariaLabel: "Heading 3", toggle: true }
        ]
      },
      {
        label: "Inline style",
        items: [
          { action: "bold", text: "B", ariaLabel: "Bold", toggle: true },
          { action: "italic", text: "I", ariaLabel: "Italic", toggle: true },
          { action: "strikethrough", text: "S", ariaLabel: "Strikethrough", toggle: true },
          { action: "inlineCode", text: "</>", ariaLabel: "Inline code", toggle: true },
          { action: "link", text: "Link", ariaLabel: "Link", toggle: true }
        ]
      },
      {
        label: "Lists and blocks",
        items: [
          { action: "bulletList", text: "• List", ariaLabel: "Bullet list", toggle: true },
          { action: "orderedList", text: "1. List", ariaLabel: "Numbered list", toggle: true },
          { action: "taskList", text: "☑ Task", ariaLabel: "Task list", toggle: true },
          { action: "blockquote", text: "Quote", ariaLabel: "Blockquote", toggle: true },
          { action: "codeBlock", text: "Code", ariaLabel: "Fenced code block", toggle: true }
        ]
      },
      {
        label: "Insert",
        items: [
          { action: "table", text: "Table", ariaLabel: "Insert table" },
          { action: "hr", text: "HR", ariaLabel: "Insert thematic break" }
        ]
      }
    ];

    groups.forEach((group, groupIndex) => {
      if (groupIndex > 0) {
        const sep = doc.createElement("span");
        sep.className = "wmd-toolbar-sep";
        sep.setAttribute("role", "separator");
        sep.setAttribute("aria-orientation", "vertical");
        bar.append(sep);
      }
      const groupEl = doc.createElement("div");
      groupEl.className = "wmd-toolbar-group";
      groupEl.setAttribute("role", "group");
      groupEl.setAttribute("aria-label", group.label);

      for (const item of group.items) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "wmd-tool-btn";
        btn.textContent = item.text;
        btn.setAttribute("aria-label", item.ariaLabel);
        btn.title = item.ariaLabel;
        btn.dataset.testid = `wmd-tool-${item.action}`;
        if (item.toggle) {
          btn.setAttribute("aria-pressed", "false");
        }
        btn.addEventListener("click", () => {
          this.visualSurface?.executeAction(item.action);
        });
        this.toolbarButtons.set(item.action, btn);
        groupEl.append(btn);
      }
      bar.append(groupEl);
    });

    installRovingFocusgroupFallback(bar, "button.wmd-tool-btn");
    return bar;
  }

  private updateToolbarPressedState(fmt: ActiveFormatState): void {
    const setPressed = (action: FormattingAction, active: boolean) => {
      this.toolbarButtons.get(action)?.setAttribute("aria-pressed", active ? "true" : "false");
    };
    setPressed("paragraph", fmt.headingLevel === null && !fmt.codeBlock);
    setPressed("h1", fmt.headingLevel === 1);
    setPressed("h2", fmt.headingLevel === 2);
    setPressed("h3", fmt.headingLevel === 3);
    setPressed("bold", fmt.bold);
    setPressed("italic", fmt.italic);
    setPressed("strikethrough", fmt.strikethrough);
    setPressed("inlineCode", fmt.inlineCode);
    setPressed("link", fmt.link);
    setPressed("blockquote", fmt.blockquote);
    setPressed("bulletList", fmt.bulletList);
    setPressed("orderedList", fmt.orderedList);
    setPressed("taskList", fmt.taskList);
    setPressed("codeBlock", fmt.codeBlock);
  }

  private applyTabVisibility(): void {
    const isVisual = this.mode === "visual";
    this.visualTabBtn.setAttribute("aria-selected", isVisual ? "true" : "false");
    this.sourceTabBtn.setAttribute("aria-selected", isVisual ? "false" : "true");
    this.visualTabBtn.toggleAttribute("focusgroupstart", isVisual);
    this.sourceTabBtn.toggleAttribute("focusgroupstart", !isVisual);

    if (isVisual) {
      this.visualPanelEl.removeAttribute("hidden");
      this.sourcePanelEl.setAttribute("hidden", "until-found");
      this.toolbarEl.hidden = false;
    } else {
      this.sourcePanelEl.removeAttribute("hidden");
      this.visualPanelEl.setAttribute("hidden", "");
      this.toolbarEl.hidden = true;
    }
  }

  private syncFullscreenButton(): void {
    if (!this.fullscreenBtn) return;
    if (!this.hostCapabilities.canFullscreen) {
      this.fullscreenBtn.hidden = true;
      return;
    }
    this.fullscreenBtn.hidden = false;
    this.fullscreenBtn.textContent = this.hostCapabilities.isFullscreen
      ? "Exit Fullscreen"
      : "Fullscreen";
  }

  private syncCompatibilityUi(): void {
    const visualSupported = this.visualBlockedReasons.length === 0;
    if (visualSupported) {
      this.visualTabBtn.removeAttribute("aria-disabled");
    } else {
      this.visualTabBtn.setAttribute("aria-disabled", "true");
    }
    this.renderBanner(this.machine.getSnapshot());
  }

  private renderSnapshot(snap: EditorMachineSnapshot): void {
    if (!this.titleEl) return;

    this.titleEl.textContent = snap.title || "Untitled Document";
    this.statusPillEl.dataset.state = snap.status;

    const statusLabels: Record<EditorMachineSnapshot["status"], string> = {
      loading: "Loading…",
      saved: "Saved",
      unsaved: "Unsaved changes",
      saving: "Saving…",
      error: "Save error",
      conflict: "Revision conflict"
    };
    this.statusPillEl.textContent = statusLabels[snap.status];

    const saveDisabled = snap.status === "saving" || snap.status === "conflict" || !snap.id;
    if (saveDisabled) {
      this.saveBtn.setAttribute("aria-disabled", "true");
    } else {
      this.saveBtn.removeAttribute("aria-disabled");
    }

    const metrics = computeDocumentMetrics(snap.draftMarkdown);
    const kb = (metrics.bytes / 1024).toFixed(1);
    const maxKb = Math.round(this.maxMarkdownBytes / 1024);
    this.footerStatsEl.textContent = `${metrics.words} ${metrics.words === 1 ? "word" : "words"} · ${kb} / ${maxKb} KiB`;
    this.footerRevEl.textContent = snap.id ? `Revision ${snap.revision}` : "Revision —";

    this.renderBanner(snap);
  }

  private renderBanner(snap: EditorMachineSnapshot): void {
    if (!this.bannerEl) return;
    this.bannerActionsEl.replaceChildren();

    if (snap.status === "conflict") {
      this.bannerEl.hidden = false;
      this.bannerEl.dataset.kind = "conflict";
      this.bannerEl.setAttribute("role", "alert");
      const revSuffix =
        snap.conflictRevision !== null ? ` (server is at revision ${snap.conflictRevision})` : "";
      this.bannerTextEl.textContent = `Conflict${revSuffix}: autosave is paused so your draft is not lost. Copy your draft or reload the server version.`;

      const copyDraftBtn = this.makeButton("Copy Draft", "wmd-btn", "wmd-conflict-copy", () => {
        void this.copyMarkdown();
      });
      const reloadServerBtn = this.makeButton(
        "Reload Server Version",
        "wmd-btn wmd-btn-primary",
        "wmd-conflict-reload",
        () => {
          this.openConfirmDialog({
            title: "Discard local draft and reload?",
            message:
              "Reloading the latest server revision will replace your unsaved local draft. Copy your draft first if you want to keep those edits.",
            actions: [
              { label: "Keep My Draft", value: "cancel", safeDefault: true },
              { label: "Copy Draft", value: "copy" },
              { label: "Discard & Reload Server Version", value: "reload", primary: true }
            ],
            onChoice: async (choice) => {
              if (choice === "copy") {
                await this.copyMarkdown();
              } else if (choice === "reload") {
                await this.performConfirmedRefresh();
              }
            }
          });
        }
      );
      this.bannerActionsEl.append(copyDraftBtn, reloadServerBtn);
      return;
    }

    if (snap.status === "error") {
      this.bannerEl.hidden = false;
      this.bannerEl.dataset.kind = "error";
      this.bannerEl.setAttribute("role", "alert");
      this.bannerTextEl.textContent = snap.errorMessage
        ? `Save failed: ${snap.errorMessage}`
        : "Save failed. Your draft is retained locally.";

      if (snap.errorCode !== "too_large") {
        const retryBtn = this.makeButton("Retry Save", "wmd-btn wmd-btn-primary", "wmd-retry-btn", () => {
          void this.saveNow();
        });
        this.bannerActionsEl.append(retryBtn);
      }
      return;
    }

    if (this.visualBlockedReasons.length > 0) {
      this.bannerEl.hidden = false;
      this.bannerEl.dataset.kind = "fidelity";
      this.bannerEl.removeAttribute("role");
      this.bannerTextEl.textContent = `Source-only safeguard: ${this.visualBlockedReasons.join(" ")}`;
      return;
    }

    this.bannerEl.hidden = true;
    this.bannerEl.removeAttribute("role");
  }

  private openConfirmDialog(config: {
    title: string;
    message: string;
    actions: Array<{ label: string; value: string; primary?: boolean; safeDefault?: boolean }>;
    onChoice: (choice: string) => void | Promise<void>;
  }): void {
    this.confirmTitleEl.textContent = config.title;
    this.confirmMessageEl.textContent = config.message;
    this.confirmActionsEl.replaceChildren();

    for (const act of config.actions) {
      const btn = this.container.ownerDocument.createElement("button");
      btn.type = "button";
      btn.value = act.value;
      btn.className = act.primary ? "wmd-btn wmd-btn-primary" : "wmd-btn";
      btn.dataset.testid = `wmd-dialog-${act.value}`;
      btn.textContent = act.label;
      if (act.safeDefault) {
        btn.autofocus = true;
      }
      btn.addEventListener("click", () => {
        if (typeof this.confirmDialogEl.close === "function") {
          this.confirmDialogEl.close(act.value);
        } else {
          this.confirmDialogEl.returnValue = act.value;
          this.confirmDialogEl.removeAttribute("open");
          this.confirmDialogEl.dispatchEvent(new Event("close"));
        }
      });
      this.confirmActionsEl.append(btn);
    }

    const onClose = () => {
      this.confirmDialogEl.removeEventListener("close", onClose);
      const choice = this.confirmDialogEl.returnValue;
      this.confirmDialogEl.returnValue = "";
      if (choice && choice !== "cancel") {
        void config.onChoice(choice);
      }
    };

    this.confirmDialogEl.returnValue = "";
    this.confirmDialogEl.addEventListener("close", onClose);
    if (typeof this.confirmDialogEl.showModal === "function") {
      this.confirmDialogEl.showModal();
    } else {
      // jsdom fallback where HTMLDialogElement.showModal may not be implemented
      this.confirmDialogEl.setAttribute("open", "");
    }
  }

  private makeButton(
    label: string,
    className: string,
    testId: string,
    onClick: () => void | Promise<void>
  ): HTMLButtonElement {
    const btn = this.container.ownerDocument.createElement("button");
    btn.type = "button";
    btn.className = className;
    btn.dataset.testid = testId;
    btn.textContent = label;
    btn.addEventListener("click", () => {
      void onClick();
    });
    return btn;
  }
}
