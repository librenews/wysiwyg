import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as viteBuild } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../..");
const rubyBin =
  process.env.RUBY_BIN ??
  (fs.existsSync("/Users/mterenzi/.rbenv/versions/3.4.13/bin/ruby")
    ? "/Users/mterenzi/.rbenv/versions/3.4.13/bin/ruby"
    : "ruby");

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        reject(new Error("Could not allocate free port"));
      }
    });
    srv.on("error", reject);
  });
}

async function buildHostHarnessJs(): Promise<string> {
  const out = await viteBuild({
    root: rootDir,
    logLevel: "silent",
    build: {
      write: false,
      lib: {
        entry: path.join(rootDir, "scripts/phase0-spike/host-harness.ts"),
        name: "SpikeHostHarness",
        formats: ["iife"],
        fileName: () => "harness.js"
      }
    }
  });
  const bundle = Array.isArray(out) ? out[0]! : out;
  if (!("output" in bundle)) {
    throw new Error("Unexpected Vite build output");
  }
  const chunk = bundle.output.find((item) => item.type === "chunk");
  if (!chunk || chunk.type !== "chunk") {
    throw new Error("Missing harness JS chunk");
  }
  return chunk.code;
}

test.describe("Phase 0 MCP Apps + Crepe + Ruby Streamable HTTP Spike", () => {
  let rubyProc: ChildProcess | null = null;
  let hostServer: http.Server | null = null;
  let spikePort = 0;
  let hostPort = 0;

  test.beforeAll(async () => {
    spikePort = await getFreePort();
    rubyProc = spawn(rubyBin, [path.join(rootDir, "scripts/phase0-spike/spike_server.rb")], {
      env: { ...process.env, SPIKE_PORT: String(spikePort) },
      stdio: ["ignore", "pipe", "pipe"]
    });

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out starting Ruby spike server")), 10_000);
      rubyProc!.stdout!.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("SPIKE_READY")) {
          clearTimeout(timeout);
          resolve();
        }
      });
      rubyProc!.stderr!.on("data", (chunk: Buffer) => {
        // surface fatal startup errors if process exits
        void chunk;
      });
      rubyProc!.on("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Ruby spike server exited prematurely with code ${code}`));
      });
    });

    const harnessJs = await buildHostHarnessJs();
    hostPort = await getFreePort();
    hostServer = http.createServer((req, res) => {
      if (req.url === "/harness.js") {
        res.writeHead(200, { "Content-Type": "application/javascript" });
        res.end(harnessJs);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>MCP Apps Host</title></head>
<body>
  <iframe id="mcp-app-frame" title="MCP App Sandbox" sandbox="allow-scripts" style="width:100%;height:520px;border:1px solid #ccc;"></iframe>
  <script src="/harness.js"></script>
</body>
</html>`);
    });
    await new Promise<void>((resolve) => hostServer!.listen(hostPort, "127.0.0.1", () => resolve()));
  });

  test.afterAll(async () => {
    if (rubyProc) {
      rubyProc.kill("SIGTERM");
      rubyProc = null;
    }
    if (hostServer) {
      await new Promise<void>((resolve) => hostServer!.close(() => resolve()));
      hostServer = null;
    }
  });

  test("initializes single-file Crepe UI under strict CSP, preserves untouched source, saves via host bridge, handles theme, resize, clipboard fallback, and teardown", async ({ page }) => {
    const baseUrl = `http://127.0.0.1:${spikePort}`;
    const mcpUrl = `${baseUrl}/mcp`;

    // 1. Obtain real OAuth 2.1 token via PKCE S256
    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const redirectUri = "http://127.0.0.1:43111/callback";

    const authResp = await fetch(
      `${baseUrl}/oauth/authorize?` +
        new URLSearchParams({
          response_type: "code",
          client_id: "preregistered-spike-client",
          redirect_uri: redirectUri,
          code_challenge: challenge,
          code_challenge_method: "S256",
          resource: mcpUrl,
          state: "e2e-state-1"
        }),
      { redirect: "manual" }
    );
    expect(authResp.status).toBe(302);
    const redirectLoc = new URL(authResp.headers.get("location")!);
    const code = redirectLoc.searchParams.get("code")!;
    expect(redirectLoc.searchParams.get("iss")).toBe(baseUrl);

    const tokenResp = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: "preregistered-spike-client",
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: mcpUrl
      })
    });
    expect(tokenResp.status).toBe(200);
    const { access_token: accessToken } = (await tokenResp.json()) as { access_token: string };

    // 2. Fetch UI resource HTML and initial open_synthetic_doc result from Ruby MCP server
    const callMcp = async (method: string, params: Record<string, unknown>) => {
      const r = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
      });
      expect(r.status).toBe(200);
      const body = (await r.json()) as { result: Record<string, unknown> };
      return body.result;
    };

    const resourceResult = await callMcp("resources/read", { uri: "ui://wysiwyg/spike-editor.html" });
    const uiHtml = ((resourceResult.contents as Array<{ text: string }>)[0]!).text;

    const initialToolResult = await callMcp("tools/call", {
      name: "open_synthetic_doc",
      arguments: { id: "00000000-0000-4000-8000-000000000001" }
    });

    // 3. Track page & CSP errors
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`http://127.0.0.1:${hostPort}/`);

    // Wire AppBridge BEFORE loading srcdoc so ui/initialize is never missed
    await page.evaluate(
      async ({ uiHtml, mcpUrl, accessToken, initialToolResult }) => {
        const iframe = document.getElementById("mcp-app-frame") as HTMLIFrameElement;
        await (window as unknown as {
          __createSpikeHostBridge: (opts: unknown) => Promise<void>;
        }).__createSpikeHostBridge({
          iframe,
          mcpUrl,
          accessToken,
          initialResult: initialToolResult
        });
        iframe.srcdoc = uiHtml;
        await (window as unknown as { __deliverInitialResult: () => Promise<void> }).__deliverInitialResult();
      },
      { uiHtml, mcpUrl, accessToken, initialToolResult }
    );

    const frame = page.frameLocator("#mcp-app-frame");
    await expect(frame.getByTestId("save-status")).toHaveText("Loaded (rev 1)");
    await expect(frame.locator("#doc-title")).toHaveText("Synthetic Phase 0 Document");

    // 4. Verify untouched Markdown byte fidelity (Setext heading `Title\n=====` preserved!)
    const iframeHandle = await page.locator("#mcp-app-frame").elementHandle();
    const contentFrame = await iframeHandle!.contentFrame();
    const untouchedMarkdown = await contentFrame!.evaluate(() =>
      (window as unknown as { __spikeGetMarkdown: () => string }).__spikeGetMarkdown()
    );
    const expectedInitial = ((initialToolResult.structuredContent as { document: { markdown: string } }).document).markdown;
    expect(untouchedMarkdown).toBe(expectedInitial);

    // 5. Verify auto-resize notification arrived at host
    const eventsBefore = await page.evaluate(
      () => (window as unknown as { __spikeEvents: { initialized: boolean; sizes: Array<{ height: number }> } }).__spikeEvents
    );
    expect(eventsBefore.initialized).toBe(true);
    expect(eventsBefore.sizes.length).toBeGreaterThan(0);
    expect(eventsBefore.sizes[0]!.height).toBeGreaterThan(50);

    // 6. Edit visually inside ProseMirror and save through host-mediated callServerTool -> Ruby MCP server
    const pmEditor = frame.locator(".ProseMirror");
    await pmEditor.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" appended");

    await frame.getByTestId("save-btn").click();
    await expect(frame.getByTestId("save-status")).toHaveText("Saved (rev 2)");
    await expect(frame.getByTestId("rev-badge")).toHaveText("rev 2");

    // 7. Theme update from host -> iframe
    await page.evaluate(async () => {
      await (window as unknown as {
        __spikeBridge: { sendHostContextChange: (ctx: { theme: string }) => Promise<void> };
      }).__spikeBridge.sendHostContextChange({ theme: "dark" });
    });
    await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark");

    // 8. Clipboard fallback inside sandboxed iframe without clipboard-write permission
    await frame.getByTestId("copy-btn").click();
    await expect(frame.getByTestId("copy-fallback")).toBeVisible();
    const fallbackValue = await frame.locator("#fallback-textarea").inputValue();
    expect(fallbackValue).toContain("Synthetic Phase 0 document");

    // 9. Teardown lifecycle
    const teardownResult = await page.evaluate(async () => {
      return await (window as unknown as {
        __spikeBridge: { teardownResource: (p: Record<string, never>) => Promise<Record<string, unknown>> };
      }).__spikeBridge.teardownResource({});
    });
    expect(teardownResult).toEqual({});
    expect(pageErrors).toEqual([]);
  });
});
