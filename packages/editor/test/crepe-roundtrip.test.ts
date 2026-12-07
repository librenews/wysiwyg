import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  areMarkdownAstsSemanticallyEqual,
  CrepeVisualSurface
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, "../../document-protocol/fixtures/v1-fixtures.json"),
    "utf8"
  )
);

beforeAll(() => {
  if (!("IntersectionObserver" in globalThis)) {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  }
});

describe("CrepeVisualSurface untouched byte fidelity and semantic round-trips", () => {
  it("preserves exact original bytes for every untouched visual-compatible fixture", async () => {
    const samples: Array<{ name: string; markdown: string }> = [
      ...fixtures.valid_documents.map((d: { name: string; document: { markdown: string } }) => ({
        name: d.name,
        markdown: d.document.markdown
      })),
      ...fixtures.markdown_fidelity_fixtures
        .filter((f: { supported_visual: boolean }) => f.supported_visual)
        .map((f: { name: string; markdown: string }) => ({
          name: f.name,
          markdown: f.markdown
        }))
    ];

    for (const sample of samples) {
      const root = document.createElement("div");
      document.body.append(root);
      const userChanges: string[] = [];

      const surface = new CrepeVisualSurface({
        root,
        initialMarkdown: sample.markdown,
        onUserMarkdownChange: (md) => userChanges.push(md)
      });

      await surface.mount();
      try {
        // 1. No dirty callbacks emitted during initialization
        expect(userChanges, `${sample.name} emitted spurious change`).toEqual([]);
        // 2. Exact byte-for-byte preservation on untouched document
        expect(surface.getMarkdown(), `${sample.name} altered bytes`).toBe(sample.markdown);
      } finally {
        await surface.destroy();
        root.remove();
      }
    }
  });

  it("executes formatting toolbar actions and preserves semantic AST", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const changes: string[] = [];

    const surface = new CrepeVisualSurface({
      root,
      initialMarkdown: "Hello world\n",
      onUserMarkdownChange: (md) => changes.push(md)
    });

    await surface.mount();
    try {
      surface.executeAction("h2");
      const output = surface.getMarkdown();
      expect(areMarkdownAstsSemanticallyEqual(output, "## Hello world\n")).toBe(true);
      expect(changes.length).toBeGreaterThan(0);
    } finally {
      await surface.destroy();
      root.remove();
    }
  });
});
