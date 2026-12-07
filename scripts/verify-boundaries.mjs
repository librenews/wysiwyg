#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "dist-ts") continue;
      out.push(...walkFiles(full));
    } else if (/\.(ts|tsx|js|mjs|css|html|json)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const errors = [];

function checkFiles(dir, forbiddenPatterns, contextLabel) {
  for (const file of walkFiles(dir)) {
    const rel = path.relative(rootDir, file);
    const content = fs.readFileSync(file, "utf8");
    for (const { pattern, reason } of forbiddenPatterns) {
      if (pattern.test(content)) {
        errors.push(`[${contextLabel}] ${rel}: ${reason}`);
      }
    }
  }
}

const COMMON_BACKEND_BANS = [
  { pattern: /apps\/rails/i, reason: "must not reference apps/rails backend paths" },
  { pattern: /\/oauth\/|doorkeeper|authenticity_token|csrf-token/i, reason: "must not reference Rails/OAuth specifics" },
  { pattern: /shroom/i, reason: "must remain general-purpose without consumer-specific coupling" }
];

// 1. packages/document-protocol must not import editor, MCP SDK, or Rails specifics
checkFiles(
  path.join(rootDir, "packages/document-protocol"),
  [
    ...COMMON_BACKEND_BANS,
    { pattern: /(?:from|import|require)\s*\(?["']@modelcontextprotocol\//, reason: "must not import MCP SDK" },
    { pattern: /(?:from|import|require)\s*\(?["']@milkdown\//, reason: "must not import Milkdown" },
    { pattern: /(?:from|import|require)\s*\(?["']@wysiwyg-md\/(editor|mcp-adapter)/, reason: "must not import editor or mcp-adapter" }
  ],
  "document-protocol"
);

// 2. packages/editor must not import MCP SDK, mcp-adapter, Rails URLs, or auth tokens
checkFiles(
  path.join(rootDir, "packages/editor"),
  [
    ...COMMON_BACKEND_BANS,
    { pattern: /(?:from|import|require)\s*\(?["']@modelcontextprotocol\//, reason: "editor must not import MCP SDK" },
    { pattern: /(?:from|import|require)\s*\(?["']@wysiwyg-md\/mcp-adapter/, reason: "editor must not import mcp-adapter" }
  ],
  "editor"
);

// 3. packages/mcp-adapter must not import Milkdown, editor, or Rails URLs
checkFiles(
  path.join(rootDir, "packages/mcp-adapter"),
  [
    ...COMMON_BACKEND_BANS,
    { pattern: /(?:from|import|require)\s*\(?["']@milkdown\//, reason: "mcp-adapter must not import Milkdown directly" },
    { pattern: /(?:from|import|require)\s*\(?["']@wysiwyg-md\/editor/, reason: "mcp-adapter must not import editor UI" }
  ],
  "mcp-adapter"
);

// 4. apps/standalone must not import MCP SDK or mcp-adapter
checkFiles(
  path.join(rootDir, "apps/standalone"),
  [
    ...COMMON_BACKEND_BANS,
    { pattern: /(?:from|import|require)\s*\(?["']@modelcontextprotocol\//, reason: "standalone app must not import MCP SDK" },
    { pattern: /(?:from|import|require)\s*\(?["']@wysiwyg-md\/mcp-adapter/, reason: "standalone app must not import mcp-adapter" }
  ],
  "standalone"
);

// 5. Publishable TypeScript package manifest & compiled output checks
const publishablePackages = [
  {
    dir: "packages/document-protocol",
    expectedName: "@wysiwyg-md/document-protocol",
    requiredArtifacts: ["dist/index.js", "dist/index.d.ts", "dist/conformance.js", "dist/conformance.d.ts"]
  },
  {
    dir: "packages/editor",
    expectedName: "@wysiwyg-md/editor",
    requiredArtifacts: ["dist/index.js", "dist/index.d.ts", "dist/headless.js", "dist/headless.d.ts"]
  },
  {
    dir: "packages/mcp-adapter",
    expectedName: "@wysiwyg-md/mcp-adapter",
    requiredArtifacts: ["dist/index.js", "dist/index.d.ts"]
  }
];

const seenVersions = new Set();
for (const pkgInfo of publishablePackages) {
  const pkgJsonPath = path.join(rootDir, pkgInfo.dir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  if (pkg.name !== pkgInfo.expectedName) {
    errors.push(`[package-meta] ${pkgInfo.dir}: expected name ${pkgInfo.expectedName}, got ${pkg.name}`);
  }
  if (pkg.private === true) {
    errors.push(`[package-meta] ${pkgInfo.dir}: reusable package must not set "private": true`);
  }
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    errors.push(`[package-meta] ${pkgInfo.dir}: invalid semver version "${pkg.version}"`);
  } else {
    seenVersions.add(pkg.version);
  }
  for (const [depName, depRange] of Object.entries(pkg.dependencies ?? {})) {
    if (depRange === "*") {
      errors.push(`[package-meta] ${pkgInfo.dir}: dependency "${depName}" uses "*" instead of explicit semver range`);
    }
  }
  for (const relArtifact of pkgInfo.requiredArtifacts) {
    const artifactPath = path.join(rootDir, pkgInfo.dir, relArtifact);
    if (!fs.existsSync(artifactPath)) {
      errors.push(`[package-dist] ${pkgInfo.dir}/${relArtifact} missing — run npm run build:packages first`);
    }
  }
}

if (seenVersions.size > 1) {
  errors.push(`[package-meta] mismatched package versions across reusable workspaces: ${[...seenVersions].join(", ")}`);
}

// 6. Built single-file MCP bundle check (if built)
const builtMcpHtml = path.join(rootDir, "apps/mcp-editor/dist/editor-v1.html");
if (fs.existsSync(builtMcpHtml)) {
  const html = fs.readFileSync(builtMcpHtml, "utf8");
  if (/<script[^>]+src=/i.test(html)) {
    errors.push("[mcp-bundle] apps/mcp-editor/dist/editor-v1.html contains external <script src=...>");
  }
  if (/<link[^>]+rel=["']stylesheet["'][^>]+href=/i.test(html)) {
    errors.push("[mcp-bundle] apps/mcp-editor/dist/editor-v1.html contains external stylesheet <link>");
  }
  if (/fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com/i.test(html)) {
    errors.push("[mcp-bundle] apps/mcp-editor/dist/editor-v1.html references external CDN/font hosts");
  }
}

if (errors.length > 0) {
  console.error("Architecture boundary violations detected:");
  for (const err of errors) {
    console.error("  - " + err);
  }
  process.exit(1);
}

console.log("Architecture boundaries and publishable package metadata verified.");
