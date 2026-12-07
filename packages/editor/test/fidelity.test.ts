import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applyLineEndingStyle,
  areMarkdownAstsSemanticallyEqual,
  classifyLinkUrl,
  computeDocumentMetrics,
  detectLineEndingStyle,
  inspectMarkdownCompatibility
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, "../../document-protocol/fixtures/v1-fixtures.json"),
    "utf8"
  )
);

describe("Markdown fidelity, AST comparison, link safety, and metrics", () => {
  it("classifies shared fidelity fixtures into visual-supported vs source-only safeguard", () => {
    for (const fixture of fixtures.markdown_fidelity_fixtures) {
      const report = inspectMarkdownCompatibility(fixture.markdown);
      expect(report.visualSupported, fixture.name).toBe(fixture.supported_visual);
      if (!fixture.supported_visual) {
        expect(report.reasons.length, fixture.name).toBeGreaterThan(0);
      }
    }
  });

  it("allows code blocks containing HTML or --- without false-positive blocking", () => {
    const md = "# Safe Code Fence\n\n```html\n<script>alert('not real html')</script>\n---\n:::note\n```\n";
    const report = inspectMarkdownCompatibility(md);
    expect(report.visualSupported).toBe(true);
    expect(report.reasons).toEqual([]);
  });

  it("blocks unsafe link URL schemes including control-char obfuscation", () => {
    const unsafeUrls = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "java\nscript:alert(1)",
      "java\tscript:alert(1)",
      "  javascript:void(0)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "//evil.example.com/payload"
    ];
    for (const url of unsafeUrls) {
      expect(classifyLinkUrl(url).safe, url).toBe(false);
    }

    expect(classifyLinkUrl("https://modelcontextprotocol.io/docs")).toEqual({
      safe: true,
      external: true,
      normalizedUrl: "https://modelcontextprotocol.io/docs"
    });
    expect(classifyLinkUrl("http://localhost:3000/test")).toEqual({
      safe: true,
      external: true,
      normalizedUrl: "http://localhost:3000/test"
    });
    expect(classifyLinkUrl("#section-2")).toEqual({
      safe: true,
      external: false,
      normalizedUrl: "#section-2"
    });
  });

  it("compares Markdown ASTs semantically across equivalent syntax", () => {
    expect(
      areMarkdownAstsSemanticallyEqual(
        "Heading\n=======\n\n* item one\n* item two\n",
        "# Heading\n\n- item one\n- item two\n"
      )
    ).toBe(true);

    expect(
      areMarkdownAstsSemanticallyEqual("# Heading A\n", "# Heading B\n")
    ).toBe(false);
  });

  it("preserves CRLF vs LF line ending style", () => {
    const crlf = "# Title\r\n\r\nBody line\r\n";
    expect(detectLineEndingStyle(crlf)).toBe("\r\n");
    // Browser textarea normalizes CRLF -> LF on read; applyLineEndingStyle restores CRLF
    const fromTextarea = "# Title\n\nBody line edited\n";
    expect(applyLineEndingStyle(fromTextarea, "\r\n")).toBe("# Title\r\n\r\nBody line edited\r\n");

    const lf = "# Title\n\nBody line\n";
    expect(detectLineEndingStyle(lf)).toBe("\n");
    expect(applyLineEndingStyle(lf, "\n")).toBe(lf);
  });

  it("computes word count and UTF-8 bytes accurately for Unicode and empty docs", () => {
    expect(computeDocumentMetrics("")).toEqual({ words: 0, bytes: 0 });
    expect(computeDocumentMetrics("   \n\t  ")).toEqual({ words: 0, bytes: 7 });

    const sample = "Hello world 🚀";
    const metrics = computeDocumentMetrics(sample);
    expect(metrics.words).toBe(2);
    expect(metrics.bytes).toBe(16);
  });
});
