# Host Compatibility Matrix (`wysiwyg.md` MVP)

This matrix records **actually tested** interoperability results versus **unverified** external hosts. Per project policy, unverified host integrations are never claimed as tested.

## Protocol & SDK Baseline

- **MCP Wire Protocol Versions Supported:** `2026-07-28` (stateless modern lifecycle, SEP-2575) and `2025-11-25` / `2025-06-18` / `2025-03-26` (handshake lifecycle over stateless Streamable HTTP)
- **MCP Apps Extension:** `io.modelcontextprotocol/ui` (`SEP-1865`), resource MIME `text/html;profile=mcp-app`, URI `ui://wysiwyg/editor-v1.html`
- **Authorization:** OAuth 2.1 Authorization Code + PKCE (`S256`), RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`), RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`), RFC 8707 `resource` audience binding, RFC 9207 `iss` response parameter, CIMD + pre-registration + legacy DCR fallback

---

## Tested vs. Unverified Hosts

| Host / Client | Protocol Revision | OAuth Discovery & PKCE | MCP Apps UI (`ui://`) | Headless CRUD Tools | Clipboard / Fullscreen Fallback | Status |
|---|---|---|---|---|---|---|
| Official Ruby `MCP::Client::HTTP` (`mcp` `1.13.0`, modern mode) | `2026-07-28` | **Verified** (PRM, AS metadata, CIMD, Pre-reg, PKCE S256, RFC 8707, RFC 9207) | Resource discovery & `resources/read` **Verified** | **Verified** | Headless text fallback **Verified** | **Verified (Automated)** |
| Official Ruby `MCP::Client::HTTP` (`mcp` `1.13.0`, handshake mode) | `2025-11-25` | **Verified** (DCR + Pre-reg + PKCE S256) | Resource discovery & `resources/read` **Verified** | **Verified** | Headless text fallback **Verified** | **Verified (Automated)** |
| Official `@modelcontextprotocol/ext-apps` `AppBridge` (`2.0.4`) in Chromium `<iframe sandbox="allow-scripts">` | `SEP-1865` | **Verified** (host-proxied bearer token) | **Verified** (`ui/initialize`, `ontoolresult`, `callServerTool`, auto-resize, light/dark theme, teardown, strict `default-src 'none'` CSP) | **Verified** | **Verified** (selectable raw Markdown textarea when `navigator.clipboard` denied; fullscreen button hidden when host omits fullscreen mode) | **Verified (Playwright E2E)** |
| Standalone Static Browser (`apps/standalone`, Chromium) | Portable `DocumentAdapter` v1 | N/A (in-memory demo) | **Verified** (same `@wysiwyg-md/editor` package) | N/A | **Verified** | **Verified (Phase 1+)** |
| Non-Rails Mock MCP Server (Node/TypeScript contract harness) | Portable v1 tool contract | N/A (local mock host) | **Verified** (serves identical `editor-v1.html` unchanged) | **Verified** | **Verified** | **Verified (Phase 3+)** |
| Antigravity / Claude Desktop / Claude.ai / ChatGPT MCP Apps / VS Code Copilot | `2025-11-25` / `2026-07-28` + `SEP-1865` | Implemented per spec; **Unverified live** | Implemented per spec (`_meta.ui.resourceUri` + legacy `_meta["ui/resourceUri"]`); **Unverified live** | Text + `structuredContent` fallbacks implemented; **Unverified live** | Graceful capability detection implemented | **Unverified** (requires public HTTPS deployment & live user account in target commercial host) |

---

## Documented Host Capability Fallbacks

1. **Headless / Non-UI MCP Clients:** Every document operation (`create_document`, `list_documents`, `get_document`, `open_document`, `update_document`, `rename_document`, `delete_document`) returns human-readable `content` text blocks alongside `structuredContent`. `get_document` and `open_document` include the raw Markdown in their text fallback so agents and CLI clients without `io.modelcontextprotocol/ui` support have complete read/write functionality.
2. **Clipboard Restricted in Sandboxed Iframes:** If `navigator.clipboard.writeText` is absent or throws `NotAllowedError`, the editor automatically reveals a read-only pre-selected `<textarea>` containing the raw Markdown so the user can press `Cmd/Ctrl+C`.
3. **Fullscreen Unavailable:** Fullscreen toggle is displayed only when `hostContext.availableDisplayModes` explicitly includes `"fullscreen"`.
4. **External Links:** External `http:` / `https:` links inside documents are never navigated inside the sandboxed iframe; in MCP mode they delegate to `app.openLink({ url })` when `hostCapabilities.openLinks` is advertised, and unsafe schemes (`javascript:`, `data:`, `vbscript:`, `file:`) are blocked unconditionally.
5. **Teardown / Sudden Iframe Unmount:** Some MCP Apps hosts (including Antigravity, per `ext-apps` host documentation) destroy the iframe without sending `ui/resource-teardown` and abort in-flight `tools/call` requests. Therefore, `wysiwyg.md` autosaves eagerly (~1s debounce), exposes clear `Unsaved` / `Saving…` / `Saved` status, implements best-effort `onteardown` flush when called, and never promises unsaved edits survive closing the host view.
