import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { CrepeBuilder } from "@milkdown/crepe/builder";
import { cursor } from "@milkdown/crepe/feature/cursor";
import { listItem } from "@milkdown/crepe/feature/list-item";
import { linkTooltip } from "@milkdown/crepe/feature/link-tooltip";
import { placeholder } from "@milkdown/crepe/feature/placeholder";
import { toolbar } from "@milkdown/crepe/feature/toolbar";
import { codeMirror } from "@milkdown/crepe/feature/code-mirror";
import { table } from "@milkdown/crepe/feature/table";
import { toggleLinkCommand } from "@milkdown/kit/component/link-tooltip";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { uploadConfig } from "@milkdown/kit/plugin/upload";
import {
  addBlockTypeCommand,
  codeBlockSchema,
  headingSchema,
  hrSchema,
  linkSchema,
  paragraphSchema,
  selectTextNearPosCommand,
  setBlockTypeCommand,
  toggleBlockquoteCommand,
  toggleBulletListCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleOrderedListCommand,
  toggleStrongCommand
} from "@milkdown/kit/preset/commonmark";
import {
  createTable,
  getGfmFormat,
  toggleStrikethroughCommand,
  toggleTaskListCommand
} from "@milkdown/kit/preset/gfm";
import { isMarkActive } from "@milkdown/kit/prose";
import { classifyLinkUrl } from "./fidelity.js";

export type FormattingAction =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "bold"
  | "italic"
  | "strikethrough"
  | "inlineCode"
  | "link"
  | "blockquote"
  | "bulletList"
  | "orderedList"
  | "taskList"
  | "codeBlock"
  | "table"
  | "hr";

export interface ActiveFormatState {
  headingLevel: number | null;
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  inlineCode: boolean;
  link: boolean;
  blockquote: boolean;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  codeBlock: boolean;
}

export interface CrepeSurfaceOptions {
  root: HTMLElement;
  initialMarkdown: string;
  placeholderText?: string;
  onUserMarkdownChange: (markdown: string) => void;
  onFormatStateChange?: (state: ActiveFormatState) => void;
  onOpenExternalLink?: (url: string) => void | Promise<void>;
  onBlockedLink?: (rawUrl: string) => void;
  onCopyLink?: (url: string) => void;
}

export class CrepeVisualSurface {
  private readonly options: CrepeSurfaceOptions;
  private builder: CrepeBuilder | null = null;
  private suppressUpdates = false;
  private lastKnownMarkdown: string;
  private readonly boundClickHandler: (event: MouseEvent) => void;

  constructor(options: CrepeSurfaceOptions) {
    this.options = options;
    this.lastKnownMarkdown = options.initialMarkdown;
    this.boundClickHandler = (event: MouseEvent) => this.handleRootClick(event);
  }

  async mount(): Promise<void> {
    this.suppressUpdates = true;
    this.options.root.replaceChildren();
    this.options.root.addEventListener("click", this.boundClickHandler, true);

    const crepe = new CrepeBuilder({
      root: this.options.root,
      defaultValue: this.lastKnownMarkdown,
      preserveSource: true
    });

    // Disable file drop/paste uploads completely per MVP spec (§1 & §7)
    crepe.editor.config((ctx) => {
      ctx.update(uploadConfig.key, (prev) => ({
        ...prev,
        enableHtmlFileUploader: false,
        uploader: async () => []
      }));
    });

    crepe
      .addFeature(cursor)
      .addFeature(listItem)
      .addFeature(linkTooltip, {
        onCopyLink: (url) => {
          this.options.onCopyLink?.(url);
        }
      })
      .addFeature(placeholder, {
        text: this.options.placeholderText ?? "Start writing Markdown…"
      })
      .addFeature(toolbar)
      .addFeature(codeMirror)
      .addFeature(table);

    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, nextMarkdown, prevMarkdown) => {
        if (this.suppressUpdates) return;
        if (nextMarkdown === prevMarkdown || nextMarkdown === this.lastKnownMarkdown) return;
        this.lastKnownMarkdown = nextMarkdown;
        this.options.onUserMarkdownChange(nextMarkdown);
        this.emitFormatState();
      });
      listener.selectionUpdated(() => {
        if (!this.suppressUpdates) {
          this.emitFormatState();
        }
      });
    });

    await crepe.create();
    this.builder = crepe;
    this.suppressUpdates = false;
    this.emitFormatState();
  }

  getMarkdown(): string {
    if (!this.builder) {
      return this.lastKnownMarkdown;
    }
    return this.builder.getMarkdown();
  }

  /**
   * Replaces editor Markdown from a committed server refresh or source-tab switch
   * without marking the state machine dirty. Rebuilds cleanly with `preserveSource: true`
   * so untouched blocks keep exact source bytes.
   */
  async resetMarkdown(markdown: string): Promise<void> {
    if (markdown === this.getMarkdown()) {
      this.lastKnownMarkdown = markdown;
      return;
    }
    this.lastKnownMarkdown = markdown;
    await this.destroy();
    await this.mount();
  }

  executeAction(action: FormattingAction): void {
    if (!this.builder) return;

    this.builder.editor.action((ctx) => {
      const commands = ctx.get(commandsCtx);
      const view = ctx.get(editorViewCtx);

      switch (action) {
        case "paragraph":
          commands.call(setBlockTypeCommand.key, { nodeType: paragraphSchema.type(ctx) });
          break;
        case "h1":
          commands.call(setBlockTypeCommand.key, {
            nodeType: headingSchema.type(ctx),
            attrs: { level: 1 }
          });
          break;
        case "h2":
          commands.call(setBlockTypeCommand.key, {
            nodeType: headingSchema.type(ctx),
            attrs: { level: 2 }
          });
          break;
        case "h3":
          commands.call(setBlockTypeCommand.key, {
            nodeType: headingSchema.type(ctx),
            attrs: { level: 3 }
          });
          break;
        case "bold":
          commands.call(toggleStrongCommand.key);
          break;
        case "italic":
          commands.call(toggleEmphasisCommand.key);
          break;
        case "strikethrough":
          commands.call(toggleStrikethroughCommand.key);
          break;
        case "inlineCode":
          commands.call(toggleInlineCodeCommand.key);
          break;
        case "link": {
          const markType = linkSchema.type(ctx);
          if (view.state.selection.empty && isMarkActive(view.state, markType)) {
            view.dispatch(view.state.tr.removeStoredMark(markType));
          } else {
            commands.call(toggleLinkCommand.key);
          }
          break;
        }
        case "blockquote":
          commands.call(toggleBlockquoteCommand.key);
          break;
        case "bulletList":
          commands.call(toggleBulletListCommand.key);
          break;
        case "orderedList":
          commands.call(toggleOrderedListCommand.key);
          break;
        case "taskList":
          commands.call(toggleTaskListCommand.key);
          break;
        case "codeBlock":
          commands.call(setBlockTypeCommand.key, { nodeType: codeBlockSchema.type(ctx) });
          break;
        case "table": {
          const { from } = view.state.selection;
          commands.call(addBlockTypeCommand.key, { nodeType: createTable(ctx, 3, 3) });
          commands.call(selectTextNearPosCommand.key, { pos: from });
          break;
        }
        case "hr":
          commands.call(addBlockTypeCommand.key, { nodeType: hrSchema.type(ctx) });
          break;
      }

      view.focus();
    });

    // Synchronously check if command immediately mutated markdown before Milkdown's 200ms listener debounce
    const nextMd = this.builder.getMarkdown();
    if (nextMd !== this.lastKnownMarkdown) {
      this.lastKnownMarkdown = nextMd;
      this.options.onUserMarkdownChange(nextMd);
    }
    this.emitFormatState();
  }

  getFormatState(): ActiveFormatState {
    if (!this.builder) {
      return {
        headingLevel: null,
        bold: false,
        italic: false,
        strikethrough: false,
        inlineCode: false,
        link: false,
        blockquote: false,
        bulletList: false,
        orderedList: false,
        taskList: false,
        codeBlock: false
      };
    }

    return this.builder.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const format = getGfmFormat(ctx);
      const parent = view.state.selection.$from.parent;
      const headingLevel =
        parent.type === headingSchema.type(ctx) ? (parent.attrs.level as number) : null;

      return {
        headingLevel,
        bold: Boolean(format.strong),
        italic: Boolean(format.emphasis),
        strikethrough: Boolean(format.strikethrough),
        inlineCode: Boolean(format.inlineCode),
        link: isMarkActive(view.state, linkSchema.type(ctx)),
        blockquote: Boolean(format.blockquote),
        bulletList: format.list === "bullet",
        orderedList: format.list === "ordered",
        taskList: format.list === "task",
        codeBlock: format.block === codeBlockSchema.type(ctx).name
      };
    });
  }

  async destroy(): Promise<void> {
    this.suppressUpdates = true;
    this.options.root.removeEventListener("click", this.boundClickHandler, true);
    if (this.builder) {
      const b = this.builder;
      this.builder = null;
      await b.destroy();
    }
    this.options.root.replaceChildren();
  }

  private emitFormatState(): void {
    if (!this.options.onFormatStateChange || !this.builder) return;
    try {
      this.options.onFormatStateChange(this.getFormatState());
    } catch {
      // ignore before editor view ready
    }
  }

  private handleRootClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;

    const rawHref = anchor.getAttribute("href") ?? "";
    // Prevent direct iframe navigation for all links inside the editor
    event.preventDefault();

    const classified = classifyLinkUrl(rawHref);
    if (!classified.safe) {
      this.options.onBlockedLink?.(rawHref);
      return;
    }

    // Open external links when user clicks with Cmd/Ctrl or explicitly activates link open
    if (classified.external && classified.normalizedUrl && (event.metaKey || event.ctrlKey)) {
      void this.options.onOpenExternalLink?.(classified.normalizedUrl);
    }
  }
}
