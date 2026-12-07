#!/usr/bin/env node
/**
 * Verifies downstream package consumption from an isolated external directory
 * outside the wysiwyg.md workspace (simulating an adjacent consumer repository
 * checkout under strict TypeScript `moduleResolution: "NodeNext"`, Node ESM,
 * and a downstream Vite bundle build).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tscBin = path.join(rootDir, "node_modules/typescript/bin/tsc");
const viteBin = path.join(rootDir, "node_modules/vite/bin/vite.js");

const packages = [
  {
    dir: path.join(rootDir, "packages/document-protocol"),
    name: "@wysiwyg-md/document-protocol",
    shortName: "document-protocol",
    requiredTarballFiles: [
      "package.json",
      "README.md",
      "dist/index.js",
      "dist/index.d.ts",
      "dist/conformance.js",
      "dist/conformance.d.ts",
      "schemas/document-v1.schema.json",
      "schemas/tools-v1.schema.json",
      "fixtures/v1-fixtures.json"
    ]
  },
  {
    dir: path.join(rootDir, "packages/editor"),
    name: "@wysiwyg-md/editor",
    shortName: "editor",
    requiredTarballFiles: [
      "package.json",
      "README.md",
      "dist/index.js",
      "dist/index.d.ts",
      "dist/headless.js",
      "dist/headless.d.ts"
    ]
  },
  {
    dir: path.join(rootDir, "packages/mcp-adapter"),
    name: "@wysiwyg-md/mcp-adapter",
    shortName: "mcp-adapter",
    requiredTarballFiles: ["package.json", "README.md", "dist/index.js", "dist/index.d.ts"]
  }
];

console.log("==> [1/4] Checking publishable package artifacts...");
for (const pkg of packages) {
  for (const requiredRel of pkg.requiredTarballFiles) {
    const full = path.join(pkg.dir, requiredRel);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing required package file ${pkg.name}/${requiredRel}`);
    }
  }
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wysiwyg-adjacent-consumer-"));
try {
  console.log(`==> [2/4] Typechecking external adjacent consumer (${tempDir}) under NodeNext...`);
  fs.writeFileSync(
    path.join(tempDir, "package.json"),
    JSON.stringify(
      {
        name: "external-downstream-consumer-check",
        version: "0.0.1",
        private: true,
        type: "module"
      },
      null,
      2
    )
  );

  const consumerNodeModules = path.join(tempDir, "node_modules");
  const scopeDir = path.join(consumerNodeModules, "@wysiwyg-md");
  fs.mkdirSync(scopeDir, { recursive: true });

  for (const entry of fs.readdirSync(path.join(rootDir, "node_modules"))) {
    if (entry === "@wysiwyg-md" || entry === ".bin") continue;
    fs.symlinkSync(
      path.join(rootDir, "node_modules", entry),
      path.join(consumerNodeModules, entry)
    );
  }
  for (const pkg of packages) {
    fs.symlinkSync(pkg.dir, path.join(scopeDir, pkg.shortName));
  }

  fs.writeFileSync(
    path.join(tempDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          lib: ["ES2023", "DOM", "DOM.Iterable"],
          strict: true,
          skipLibCheck: true,
          noEmit: true
        },
        include: ["consumer.ts"]
      },
      null,
      2
    )
  );

  fs.writeFileSync(
    path.join(tempDir, "consumer.ts"),
    `import {
  DocumentProtocolError,
  validateMarkdownDocument,
  type DocumentAdapter,
  type MarkdownDocument
} from "@wysiwyg-md/document-protocol";
import { runDocumentAdapterConformanceSuite } from "@wysiwyg-md/document-protocol/conformance";
import { WysiwygMarkdownEditor } from "@wysiwyg-md/editor";
import { InMemoryDocumentAdapter, inspectMarkdownCompatibility } from "@wysiwyg-md/editor/headless";
import { McpDocumentAdapter, connectMcpEditorBridge, type McpEditorBridgeOptions } from "@wysiwyg-md/mcp-adapter";

export async function verifyDownstreamTypes(): Promise<number> {
  const doc: MarkdownDocument = validateMarkdownDocument({
    id: "adj-1",
    title: "Adjacent Checkout Document",
    markdown: "# Verified\\n",
    revision: 1,
    updated_at: "2026-12-07T16:00:00Z"
  });

  const compat = inspectMarkdownCompatibility(doc.markdown);
  if (!compat.visualSupported) {
    throw new Error("Expected standard Markdown to support visual editing");
  }

  const memAdapter: DocumentAdapter = new InMemoryDocumentAdapter({ initialDocuments: [doc] });
  const bridgeOpts: McpEditorBridgeOptions = {
    getToolName: "downstream_get_doc",
    updateToolName: "downstream_save_doc",
    idArgumentName: "doc_id"
  };

  void WysiwygMarkdownEditor;
  void McpDocumentAdapter;
  void connectMcpEditorBridge;
  void DocumentProtocolError;
  void bridgeOpts;
  void memAdapter;

  const summary = await runDocumentAdapterConformanceSuite({
    createFixture: async (seed) => {
      const adapter = new InMemoryDocumentAdapter();
      const seeded = adapter.upsertDocument({
        id: seed.id ?? "conformance-1",
        title: seed.title,
        markdown: seed.markdown,
        revision: 1,
        updated_at: new Date().toISOString()
      });
      return { adapter, seeded };
    }
  });
  return summary.passed;
}
`
  );

  execFileSync(process.execPath, [tscBin, "--project", path.join(tempDir, "tsconfig.json")], {
    stdio: "inherit"
  });

  console.log("==> [3/4] Running native Node ESM imports & conformance suite from external consumer...");
  fs.writeFileSync(
    path.join(tempDir, "consumer-run.mjs"),
    `import { validateMarkdownDocument } from "@wysiwyg-md/document-protocol";
import { runDocumentAdapterConformanceSuite } from "@wysiwyg-md/document-protocol/conformance";
import { InMemoryDocumentAdapter, inspectMarkdownCompatibility } from "@wysiwyg-md/editor/headless";
import { McpDocumentAdapter } from "@wysiwyg-md/mcp-adapter";

const validated = validateMarkdownDocument({
  id: "esm-1",
  title: "Runtime ESM Check",
  markdown: "# OK\\n",
  revision: 1,
  updated_at: "2026-12-07T16:00:00Z"
});
if (validated.id !== "esm-1" || !inspectMarkdownCompatibility(validated.markdown).visualSupported) {
  throw new Error("Unexpected headless validation result");
}
if (typeof McpDocumentAdapter !== "function") {
  throw new Error("Expected McpDocumentAdapter class export");
}

const result = await runDocumentAdapterConformanceSuite({
  createFixture: async (seed) => {
    const adapter = new InMemoryDocumentAdapter();
    const seeded = adapter.upsertDocument({
      id: seed.id ?? "adj-doc-1",
      title: seed.title,
      markdown: seed.markdown,
      revision: 1,
      updated_at: new Date().toISOString()
    });
    return {
      adapter,
      seeded,
      advanceExternally: async (id, md) => adapter.simulateExternalUpdate(id, md)
    };
  }
});

console.log("DOWNSTREAM_ESM_CONFORMANCE_OK passed=" + result.passed);
`
  );

  execFileSync(process.execPath, [path.join(tempDir, "consumer-run.mjs")], {
    cwd: tempDir,
    stdio: "inherit"
  });

  console.log("==> [4/4] Bundling full UI (@wysiwyg-md/editor + @wysiwyg-md/mcp-adapter) in external consumer...");
  fs.writeFileSync(
    path.join(tempDir, "index.html"),
    `<!DOCTYPE html><html><body><div id="app"></div><script type="module" src="./ui-entry.ts"></script></body></html>`
  );
  fs.writeFileSync(
    path.join(tempDir, "ui-entry.ts"),
    `import { WysiwygMarkdownEditor } from "@wysiwyg-md/editor";
import { connectMcpEditorBridge } from "@wysiwyg-md/mcp-adapter";

void (async () => {
  const bridge = await connectMcpEditorBridge(
    {
      onInitialDocument: (doc) => {
        new WysiwygMarkdownEditor({
          container: document.getElementById("app")!,
          adapter: bridge.adapter,
          initialDocument: doc
        });
      },
      onInitialError: (err) => console.error(err)
    },
    {
      getToolName: "custom_get",
      updateToolName: "custom_update"
    }
  );
})();
`
  );

  execFileSync(process.execPath, [viteBin, "build", "--logLevel", "error"], {
    cwd: tempDir,
    stdio: "inherit"
  });

  const builtFiles = fs.readdirSync(path.join(tempDir, "dist/assets"));
  const hasCss = builtFiles.some((f) => f.endsWith(".css"));
  const hasJs = builtFiles.some((f) => f.endsWith(".js"));
  if (!hasCss || !hasJs) {
    throw new Error(`Expected downstream Vite build to emit both JS and CSS assets, got: ${builtFiles.join(", ")}`);
  }
  console.log("DOWNSTREAM_UI_BUNDLE_VERIFIED assets=" + builtFiles.length);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
