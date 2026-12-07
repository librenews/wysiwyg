import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { utf8ByteLength } from "@wysiwyg-md/document-protocol";

export interface MarkdownCompatibilityReport {
  visualSupported: boolean;
  reasons: string[];
}

interface MdastNode {
  type: string;
  children?: MdastNode[];
  value?: string;
  url?: string;
  position?: unknown;
  [key: string]: unknown;
}

const FRONT_MATTER_REGEX = /^(?:---|\+\+\+)\r?\n[\s\S]*?\r?\n(?:---|\+\+\+)(?:\r?\n|$)/;
const CUSTOM_DIRECTIVE_REGEX = /(?:^|\r?\n):{3,}[A-Za-z0-9_-]+/;
const MDX_IMPORT_EXPORT_REGEX = /(?:^|\r?\n)(?:import|export)\s+(?:[\w*{]|default\s)/;

const processor = unified().use(remarkParse).use(remarkGfm);

export function parseMarkdownAst(markdown: string): MdastNode {
  return processor.parse(markdown) as unknown as MdastNode;
}

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/(?:^|\r?\n)(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?\r?\n\1(?=\r?\n|$)/g, "\n");
}

function walkAst(node: MdastNode, visitor: (n: MdastNode) => void): void {
  visitor(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      walkAst(child, visitor);
    }
  }
}

/**
 * Inspects a Markdown document before entering Visual Mode.
 * When a document contains constructs that visual editing would strip, alter destructively,
 * or that would trigger automatic external image network requests, Visual Mode is blocked
 * and exact raw source bytes are preserved in Source Mode.
 */
export function inspectMarkdownCompatibility(markdown: string): MarkdownCompatibilityReport {
  const reasons = new Set<string>();
  const outsideCodeFences = stripFencedCodeBlocks(markdown);

  if (FRONT_MATTER_REGEX.test(markdown)) {
    reasons.add("Front matter (YAML/TOML) is preserved in Source Mode so metadata is not lost.");
  }

  if (CUSTOM_DIRECTIVE_REGEX.test(outsideCodeFences)) {
    reasons.add("Custom directives (:::) are preserved in Source Mode so block directives stay intact.");
  }

  if (MDX_IMPORT_EXPORT_REGEX.test(outsideCodeFences)) {
    reasons.add("MDX import/export statements are preserved in Source Mode.");
  }

  const ast = parseMarkdownAst(markdown);
  walkAst(ast, (node) => {
    if (node.type === "html") {
      reasons.add("Raw HTML tags are disabled in Visual Mode for security and byte fidelity.");
    }
    if (node.type === "image" || node.type === "imageReference") {
      reasons.add(
        "Image embeds are edited in Source Mode (external image fetching and uploads are disabled in MVP)."
      );
    }
    if (node.type === "footnoteDefinition" || node.type === "footnoteReference") {
      reasons.add("GFM footnotes are preserved in Source Mode to prevent loss during visual serialization.");
    }
  });

  const reasonList = [...reasons];
  return {
    visualSupported: reasonList.length === 0,
    reasons: reasonList
  };
}

/**
 * Validates that a link target uses a safe external URL scheme (`http:` or `https:`)
 * or a local document fragment (`#...`). Blocks `javascript:`, `data:`, `vbscript:`, `file:`, etc.
 */
export function classifyLinkUrl(rawUrl: string): {
  safe: boolean;
  external: boolean;
  normalizedUrl: string | null;
} {
  // Strip ASCII whitespace/control characters used to obfuscate schemes like `java\nscript:`
  const cleaned = rawUrl.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (cleaned.length === 0) {
    return { safe: false, external: false, normalizedUrl: null };
  }
  if (cleaned.startsWith("#")) {
    return { safe: true, external: false, normalizedUrl: cleaned };
  }
  try {
    const parsed = new URL(cleaned);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === "http:" || protocol === "https:") {
      return { safe: true, external: true, normalizedUrl: parsed.toString() };
    }
    return { safe: false, external: false, normalizedUrl: null };
  } catch {
    // Relative path without colon scheme (e.g. `docs/guide.md` or `/about`) is safe text,
    // though sandboxed iframes do not navigate relative links directly.
    if (!cleaned.includes(":") && !cleaned.startsWith("//")) {
      return { safe: true, external: false, normalizedUrl: cleaned };
    }
    return { safe: false, external: false, normalizedUrl: null };
  }
}

function normalizeAstForComparison(node: MdastNode): unknown {
  const clone: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "position" || value === undefined) continue;
    if (key === "ordered" && node.type === "list") {
      clone[key] = Boolean(value);
      continue;
    }
    if (key === "spread" || key === "loose") {
      // List spread formatting differences do not alter semantic list content
      continue;
    }
    if (key === "children" && Array.isArray(value)) {
      clone.children = value.map((c) => normalizeAstForComparison(c as MdastNode));
      continue;
    }
    clone[key] = value;
  }
  return clone;
}

export function areMarkdownAstsSemanticallyEqual(markdownA: string, markdownB: string): boolean {
  const astA = normalizeAstForComparison(parseMarkdownAst(markdownA));
  const astB = normalizeAstForComparison(parseMarkdownAst(markdownB));
  return JSON.stringify(astA) === JSON.stringify(astB);
}

export function detectLineEndingStyle(markdown: string): "\r\n" | "\n" {
  const crlfMatches = markdown.match(/\r\n/g)?.length ?? 0;
  if (crlfMatches === 0) return "\n";
  const bareLfMatches = markdown.replace(/\r\n/g, "").match(/\n/g)?.length ?? 0;
  return crlfMatches >= bareLfMatches ? "\r\n" : "\n";
}

export function applyLineEndingStyle(text: string, style: "\r\n" | "\n"): string {
  const lfNormalized = text.replace(/\r\n/g, "\n");
  return style === "\r\n" ? lfNormalized.replace(/\n/g, "\r\n") : lfNormalized;
}

export interface DocumentMetrics {
  words: number;
  bytes: number;
}

export function computeDocumentMetrics(markdown: string): DocumentMetrics {
  const bytes = utf8ByteLength(markdown);
  const trimmed = markdown.trim();
  if (trimmed.length === 0) {
    return { words: 0, bytes };
  }

  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
    let count = 0;
    for (const seg of segmenter.segment(trimmed)) {
      if (seg.isWordLike) count += 1;
    }
    return { words: count, bytes };
  }

  const tokens = trimmed.match(/[\p{L}\p{N}_'-]+/gu);
  return { words: tokens ? tokens.length : 0, bytes };
}
