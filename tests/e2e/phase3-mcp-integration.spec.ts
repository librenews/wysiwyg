import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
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

const STRICT_MCP_APP_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:;">`;

function injectStrictMcpCsp(html: string): string {
  return html.replace("<head>", `<head>\n    ${STRICT_MCP_APP_CSP_META}`);
}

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

async function buildHostHarnessBundle(): Promise<string> {
  const out = await viteBuild({
    root: rootDir,
    logLevel: "silent",
    build: {
      write: false,
      lib: {
        entry: path.join(rootDir, "tests/e2e/helpers/mcp-host-harness.ts"),
        name: "WysiwygMcpHostHarness",
        formats: ["iife"],
        fileName: () => "mcp-host-harness.js"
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

async function startSimulatedHostServer(opts: {
  harnessJs: string;
  getTargetMcp: () => { mcpUrl: string; accessToken?: string };
}): Promise<{ server: http.Server; port: number }> {
  const port = await getFreePort();
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/mcp-host-harness.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(opts.harnessJs);
      return;
    }

    if (req.method === "POST" && req.url === "/host-rpc") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", async () => {
        try {
          const { mcpUrl, accessToken } = opts.getTargetMcp();
          const headers: Record<string, string> = {
            "Content-Type": "application/json",
            Accept: "application/json"
          };
          if (accessToken) {
            headers.Authorization = `Bearer ${accessToken}`;
          }
          const upstream = await fetch(mcpUrl, {
            method: "POST",
            headers,
            body: Buffer.concat(chunks).toString("utf8")
          });
          const text = await upstream.text();
          res.writeHead(upstream.status, { "Content-Type": "application/json; charset=utf-8" });
          res.end(text);
        } catch (err) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: String(err) } }));
        }
      });
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Simulated MCP Apps Host</title></head>
<body>
  <iframe id="mcp-app-frame" title="wysiwyg.md MCP App" sandbox="allow-scripts" style="width:100%;height:640px;border:1px solid #cbd5e1;"></iframe>
  <script src="/mcp-host-harness.js"></script>
</body>
</html>`);
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
  return { server, port };
}

test.describe("Phase 3 End-to-End MCP Integration & Portability", () => {
  let harnessJs = "";

  test.beforeAll(async () => {
    harnessJs = await buildHostHarnessBundle();
  });

  test("Scenario A: Full Rails 8 account registration, email verification, OAuth 2.1 consent, sandboxed editor-v1.html visual editing, rapid in-flight typing, refresh dialog, conflict recovery, and revocation", async ({
    page
  }) => {
    const railsPort = await getFreePort();
    const callbackPort = await getFreePort();
    const mailboxFile = path.join(os.tmpdir(), `wysiwyg-e2e-mail-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
    const cimdUrl = "https://e2e-host.example.test/oauth/client.json";
    const callbackUri = `http://127.0.0.1:${callbackPort}/oauth/callback`;
    const railsBaseUrl = `http://127.0.0.1:${railsPort}`;
    const railsMcpUrl = `${railsBaseUrl}/mcp`;

    let capturedCallbackUrl: string | null = null;
    const callbackServer = http.createServer((req, res) => {
      capturedCallbackUrl = `http://127.0.0.1:${callbackPort}${req.url ?? ""}`;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!DOCTYPE html><html><body><h1>Authorization Complete</h1></body></html>");
    });
    await new Promise<void>((resolve) => callbackServer.listen(callbackPort, "127.0.0.1", () => resolve()));

    let currentAccessToken = "";
    const host = await startSimulatedHostServer({
      harnessJs,
      getTargetMcp: () => ({ mcpUrl: railsMcpUrl, accessToken: currentAccessToken })
    });

    const railsProc: ChildProcess = spawn(
      rubyBin,
      [path.join(rootDir, "tests/e2e/helpers/boot_rails_e2e.rb")],
      {
        env: {
          ...process.env,
          E2E_RAILS_PORT: String(railsPort),
          E2E_MAILBOX_FILE: mailboxFile,
          E2E_CIMD_URL: cimdUrl,
          E2E_CALLBACK_URI: callbackUri
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    );

    try {
      await new Promise<void>((resolve, reject) => {
        let stderrLog = "";
        const timer = setTimeout(() => reject(new Error(`Timed out starting Rails E2E server:\n${stderrLog}`)), 15_000);
        railsProc.stdout!.on("data", (chunk: Buffer) => {
          if (chunk.toString().includes("RAILS_E2E_READY")) {
            clearTimeout(timer);
            resolve();
          }
        });
        railsProc.stderr!.on("data", (chunk: Buffer) => {
          stderrLog += chunk.toString();
        });
        railsProc.on("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Rails E2E server exited prematurely (${code}):\n${stderrLog}`));
        });
      });

      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      // 1. Register new account in real browser
      await page.goto(`${railsBaseUrl}/registration/new`);
      await page.getByLabel("Email address").fill("e2e-author@example.test");
      await page.getByLabel("Password", { exact: true }).fill("super-secure-password-123");
      await page.getByRole("button", { name: "Create account" }).click();

      await expect(page.getByRole("heading", { name: "Verify your email address" })).toBeVisible();

      // 2. Read single-use verification link from mailbox capture and consume it
      const mailBody = fs.readFileSync(mailboxFile, "utf8");
      const verifyMatch = mailBody.match(/http:\/\/127\.0\.0\.1:\d+\/email_verification\/verify\?token=[A-Za-z0-9_-]+/);
      expect(verifyMatch).not.toBeNull();
      await page.goto(verifyMatch![0]);
      await expect(page.getByText("Email verified. You can now connect MCP clients.")).toBeVisible();

      // 3. Complete OAuth 2.1 Authorization Code + PKCE S256 consent in browser
      const codeVerifier = crypto.randomBytes(32).toString("base64url");
      const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

      const authorizeUrl =
        `${railsBaseUrl}/oauth/authorize?` +
        new URLSearchParams({
          response_type: "code",
          client_id: cimdUrl,
          redirect_uri: callbackUri,
          scope: "documents:read documents:write",
          state: "e2e-oauth-state-99",
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
          resource: railsMcpUrl
        }).toString();

      await page.goto(authorizeUrl);
      await expect(page.getByRole("heading", { name: "Authorize MCP Client" })).toBeVisible();
      await expect(page.getByText("Playwright MCP Apps Host")).toBeVisible();
      await expect(page.getByText("permanently delete").first()).toBeVisible();

      await page.getByRole("button", { name: "Approve access" }).click();
      await expect.poll(() => capturedCallbackUrl).not.toBeNull();

      const parsedCb = new URL(capturedCallbackUrl!);
      expect(parsedCb.searchParams.get("state")).toBe("e2e-oauth-state-99");
      expect(parsedCb.searchParams.get("iss")).toBe(railsBaseUrl);
      const authCode = parsedCb.searchParams.get("code")!;
      expect(authCode.length).toBeGreaterThan(10);

      // Exchange code + code_verifier for Bearer access token
      const tokenResp = await fetch(`${railsBaseUrl}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: authCode,
          client_id: cimdUrl,
          redirect_uri: callbackUri,
          code_verifier: codeVerifier,
          resource: railsMcpUrl
        })
      });
      expect(tokenResp.status).toBe(200);
      const tokenData = (await tokenResp.json()) as { access_token: string };
      currentAccessToken = tokenData.access_token;

      // Helper for agent-side direct MCP JSON-RPC calls
      const callRailsMcp = async (method: string, params: Record<string, unknown>) => {
        const resp = await fetch(railsMcpUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${currentAccessToken}`,
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params })
        });
        expect(resp.status).toBe(200);
        const payload = (await resp.json()) as { result: Record<string, unknown> };
        return payload.result;
      };

      // 4. Agent creates document with Setext heading to verify untouched Markdown preservation
      const initialSetextMd = "Design Specification\n====================\n\nFirst paragraph of the document.\n";
      const createdRes = await callRailsMcp("tools/call", {
        name: "create_document",
        arguments: {
          title: "MVP Design Spec",
          markdown: initialSetextMd
        }
      });
      const createdDoc = (createdRes.structuredContent as { document: { id: string; revision: number } }).document;
      expect(createdDoc.revision).toBe(1);

      const openRes = await callRailsMcp("tools/call", {
        name: "open_document",
        arguments: { id: createdDoc.id }
      });
      const uiResourceRes = await callRailsMcp("resources/read", {
        uri: "ui://wysiwyg/editor-v1.html"
      });
      const rawUiHtml = ((uiResourceRes.contents as Array<{ text: string }>)[0]!).text;
      const strictCspUiHtml = injectStrictMcpCsp(rawUiHtml);

      // 5. Mount editor-v1.html inside <iframe sandbox="allow-scripts"> via AppBridge
      await page.goto(`http://127.0.0.1:${host.port}/`);
      await page.evaluate(
        async ({ uiHtml, initialResult }) => {
          const iframe = document.getElementById("mcp-app-frame") as HTMLIFrameElement;
          await window.__createMcpHostBridge({
            iframe,
            rpcProxyUrl: "/host-rpc",
            initialResult: initialResult as never
          });
          iframe.srcdoc = uiHtml;
          await window.__deliverInitialToolResult();
        },
        { uiHtml: strictCspUiHtml, initialResult: openRes }
      );

      const frame = page.frameLocator("#mcp-app-frame");
      await expect(frame.getByTestId("wmd-doc-title")).toHaveText("MVP Design Spec");
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saved");
      await expect(frame.getByTestId("wmd-revision")).toHaveText("Revision 1");

      // Verify untouched Setext bytes preserved before any user edit
      await frame.getByTestId("wmd-tab-source").click();
      await expect(frame.getByTestId("wmd-source-textarea")).toHaveValue(initialSetextMd);
      await frame.getByTestId("wmd-tab-visual").click();

      // 6. Visual editing & explicit Save -> Revision 2
      const pm = frame.locator(".ProseMirror");
      await pm.click();
      await page.keyboard.press("End");
      await page.keyboard.type(" Visually edited.");
      await frame.getByTestId("wmd-save-btn").click();
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saved");
      await expect(frame.getByTestId("wmd-revision")).toHaveText("Revision 2");

      // 7. Rapid typing while an update_document save is in flight loses zero keystrokes
      await page.evaluate(() => window.__setArtificialSaveDelayMs(350));
      await pm.click();
      await page.keyboard.press("End");
      await page.keyboard.type(" start-save");

      // Trigger save via Ctrl+S (keeping cursor focus inside ProseMirror) and keep typing while Saving… is in flight
      await page.keyboard.press("Control+s");
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saving…");
      await page.keyboard.type(" typed-during-flight");

      // Wait for both the in-flight save (rev 3) and debounced follow-up autosave (rev 4) to settle to Saved
      await expect(frame.getByTestId("wmd-revision")).toHaveText("Revision 4", { timeout: 6_000 });
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saved", { timeout: 6_000 });
      await page.evaluate(() => window.__setArtificialSaveDelayMs(0));

      const afterRapidGet = await callRailsMcp("tools/call", {
        name: "get_document",
        arguments: { id: createdDoc.id }
      });
      const afterRapidDoc = (
        afterRapidGet.structuredContent as { document: { markdown: string; revision: number } }
      ).document;
      expect(afterRapidDoc.markdown).toContain("start-save typed-during-flight");

      // 8. External agent update + dirty Refresh modal <dialog> protection
      const agentRev = afterRapidDoc.revision;
      const agentUpdatedMd = "# Agent Restructured Spec\n\nUpdated by MCP agent externally.\n";
      const agentUpdRes = await callRailsMcp("tools/call", {
        name: "update_document",
        arguments: {
          id: createdDoc.id,
          markdown: agentUpdatedMd,
          expected_revision: agentRev
        }
      });
      const expectedAfterAgentRev = (
        agentUpdRes.structuredContent as { document: { revision: number } }
      ).document.revision;

      // Make widget dirty locally (switch to Source Mode so we can inspect exact value easily)
      await frame.getByTestId("wmd-tab-source").click();
      await frame.getByTestId("wmd-source-textarea").fill("# Unsaved Local Draft\n\nDo not lose me silently.\n");
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Unsaved changes");

      // Clicking Refresh while dirty opens confirmation <dialog> instead of overwriting
      await frame.getByTestId("wmd-refresh-btn").click();
      await expect(frame.getByTestId("wmd-confirm-dialog")).toBeVisible();
      await frame.getByTestId("wmd-dialog-cancel").click();
      await expect(frame.getByTestId("wmd-source-textarea")).toHaveValue(
        "# Unsaved Local Draft\n\nDo not lose me silently.\n"
      );

      // Confirm Discard & Reload loads the external agent revision
      await frame.getByTestId("wmd-refresh-btn").click();
      await frame.getByTestId("wmd-dialog-discard").click();
      await expect(frame.getByTestId("wmd-revision")).toHaveText(`Revision ${expectedAfterAgentRev}`);
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saved");

      // 9. Stale save conflict -> conflict banner + preserved local draft + explicit reload recovery
      const conflictAgentRes = await callRailsMcp("tools/call", {
        name: "update_document",
        arguments: {
          id: createdDoc.id,
          markdown: "# Server Winner Revision\n\nCommitted by concurrent session.\n",
          expected_revision: expectedAfterAgentRev
        }
      });
      const conflictWinnerRev = (
        conflictAgentRes.structuredContent as { document: { revision: number } }
      ).document.revision;

      await frame.getByTestId("wmd-tab-source").click();
      await frame.getByTestId("wmd-source-textarea").fill("# Stale Local Draft\n\nMy preserved conflict text.\n");
      await frame.getByTestId("wmd-save-btn").click();

      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Revision conflict");
      await expect(frame.getByTestId("wmd-banner")).toBeVisible();
      await expect(frame.getByTestId("wmd-banner-text")).toContainText(
        `server is at revision ${conflictWinnerRev}`
      );

      // Copy Draft inside sandboxed iframe opens selectable fallback containing user's conflict text
      await frame.getByTestId("wmd-conflict-copy").click();
      await expect(frame.getByTestId("wmd-copy-fallback")).toBeVisible();
      await expect(frame.getByTestId("wmd-copy-fallback-textarea")).toHaveValue(
        "# Stale Local Draft\n\nMy preserved conflict text.\n"
      );

      // Explicit Reload Server Version resolves conflict after confirmation
      await frame.getByTestId("wmd-conflict-reload").click();
      await expect(frame.getByTestId("wmd-confirm-dialog")).toBeVisible();
      await frame.getByTestId("wmd-dialog-reload").click();
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saved");
      await expect(frame.getByTestId("wmd-revision")).toHaveText(`Revision ${conflictWinnerRev}`);

      expect(pageErrors).toEqual([]);

      // 10. Connected Clients UI revocation immediately invalidates OAuth token on /mcp
      await page.goto(`${railsBaseUrl}/account/connections`);
      await expect(page.getByText("Playwright MCP Apps Host")).toBeVisible();
      await page.getByRole("button", { name: "Revoke" }).click();
      await expect(page.getByText("Revoked access for Playwright MCP Apps Host.")).toBeVisible();

      const postRevokeResp = await fetch(railsMcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentAccessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 999, method: "tools/list", params: {} })
      });
      expect(postRevokeResp.status).toBe(401);
    } finally {
      railsProc.kill("SIGTERM");
      await new Promise<void>((resolve) => callbackServer.close(() => resolve()));
      await new Promise<void>((resolve) => host.server.close(() => resolve()));
      if (fs.existsSync(mailboxFile)) {
        fs.unlinkSync(mailboxFile);
      }
    }
  });

  test("Scenario B: Unmodified editor-v1.html bundle operates end-to-end against non-Rails Node mock MCP server", async ({
    page
  }) => {
    const mockPort = await getFreePort();
    const mockMcpUrl = `http://127.0.0.1:${mockPort}/mcp`;

    const host = await startSimulatedHostServer({
      harnessJs,
      getTargetMcp: () => ({ mcpUrl: mockMcpUrl })
    });

    const mockProc: ChildProcess = spawn(
      process.execPath,
      [path.join(rootDir, "examples/non-rails-integration/mock-mcp-server.mjs")],
      {
        env: { ...process.env, MOCK_MCP_PORT: String(mockPort) },
        stdio: ["ignore", "pipe", "pipe"]
      }
    );

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out starting non-Rails mock MCP server")), 10_000);
        mockProc.stdout!.on("data", (chunk: Buffer) => {
          if (chunk.toString().includes("MOCK_MCP_READY")) {
            clearTimeout(timer);
            resolve();
          }
        });
        mockProc.on("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Mock MCP server exited prematurely (${code})`));
        });
      });

      const callMockMcp = async (method: string, params: Record<string, unknown>) => {
        const resp = await fetch(mockMcpUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params })
        });
        expect(resp.status).toBe(200);
        const body = (await resp.json()) as { result: Record<string, unknown> };
        return body.result;
      };

      const uiRes = await callMockMcp("resources/read", { uri: "ui://wysiwyg/editor-v1.html" });
      const strictCspUiHtml = injectStrictMcpCsp(((uiRes.contents as Array<{ text: string }>)[0]!).text);

      const openRes = await callMockMcp("tools/call", {
        name: "open_document",
        arguments: { id: "non-rails-doc-1" }
      });

      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.goto(`http://127.0.0.1:${host.port}/`);
      await page.evaluate(
        async ({ uiHtml, initialResult }) => {
          const iframe = document.getElementById("mcp-app-frame") as HTMLIFrameElement;
          await window.__createMcpHostBridge({
            iframe,
            rpcProxyUrl: "/host-rpc",
            initialResult: initialResult as never
          });
          iframe.srcdoc = uiHtml;
          await window.__deliverInitialToolResult();
        },
        { uiHtml: strictCspUiHtml, initialResult: openRes }
      );

      const frame = page.frameLocator("#mcp-app-frame");
      await expect(frame.getByTestId("wmd-doc-title")).toHaveText("Non-Rails Portable Bundle Verification");
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saved");
      await expect(frame.getByTestId("wmd-revision")).toHaveText("Revision 1");

      // Edit visually and save to non-Rails backend -> Revision 2
      const pm = frame.locator(".ProseMirror");
      await pm.click();
      await page.keyboard.press("End");
      await page.keyboard.type(" Saved without Rails!");
      await frame.getByTestId("wmd-save-btn").click();
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saved");
      await expect(frame.getByTestId("wmd-revision")).toHaveText("Revision 2");

      // Trigger conflict on non-Rails backend -> Revision 3
      await callMockMcp("tools/call", {
        name: "update_document",
        arguments: {
          id: "non-rails-doc-1",
          markdown: "# External Non-Rails Revision 3\n",
          expected_revision: 2
        }
      });

      await frame.getByTestId("wmd-tab-source").click();
      await frame.getByTestId("wmd-source-textarea").fill("# Stale Non-Rails Draft\n");
      await frame.getByTestId("wmd-save-btn").click();

      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Revision conflict");
      await expect(frame.getByTestId("wmd-banner-text")).toContainText("server is at revision 3");

      await frame.getByTestId("wmd-conflict-reload").click();
      await frame.getByTestId("wmd-dialog-reload").click();
      await expect(frame.getByTestId("wmd-revision")).toHaveText("Revision 3");
      await expect(frame.getByTestId("wmd-save-status")).toHaveText("Saved");

      expect(pageErrors).toEqual([]);
    } finally {
      mockProc.kill("SIGTERM");
      await new Promise<void>((resolve) => host.server.close(() => resolve()));
    }
  });
});
