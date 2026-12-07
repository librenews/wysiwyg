# Security Model & Controls (`wysiwyg.md` MVP)

## 1. Security Boundaries

```text
+----------------------------------+        HTTPS + OAuth 2.1 Bearer        +-----------------------------------+
| MCP Host / Agent                 | <------------------------------------> | Rails 8 MCP Resource Server (/mcp)|
| - Holds OAuth access/refresh tok |                                        | - TokenVerifier (expiry/revoked/  |
| - Renders sandboxed UI iframe    |                                        |   resource/user/scope checks)     |
|   +----------------------------+ |                                        | - Scoped DocumentService -> PG    |
|   | Sandboxed MCP UI Widget    | |                                        +-----------------------------------+
|   | - Zero tokens / cookies    | |
|   | - CSP: default-src 'none'  | |       +-----------------------------------+
|   | - Host-mediated tools/call | |       | Rails Browser Account Shell       |
|   +----------------------------+ |       | - Separate Secure/HttpOnly cookie |
+----------------------------------+       | - CSRF protection on all forms    |
                                           | - Consent & connected-app revoke  |
                                           +-----------------------------------+
```

1. **Zero Secrets in Embedded UI:** The single-file MCP UI (`editor-v1.html`) never receives OAuth bearer tokens, Rails session cookies, CSRF tokens, or database identifiers beyond opaque document IDs. All document loads and updates pass through `app.callServerTool`, mediated by the host's authenticated MCP connection.
2. **Strict Separation of Browser Sessions and `/mcp`:** Browser account routes use `ActionController::Base` with full Rails CSRF protection, `HttpOnly`/`SameSite=Lax` (`Secure` over HTTPS) cookies, and `Clear-Site-Data` on logout. `/mcp` is authenticated exclusively via `Authorization: Bearer <token>` and ignores browser session cookies so cross-site requests cannot ambiently authenticate against `/mcp`. CSRF is **never** disabled globally.

---

## 2. Markdown & Client-Side XSS / Exfiltration Defenses

- **No Raw HTML Rendering or `innerHTML` Sinks:** Untrusted Markdown containing raw HTML (`<script>`, `<img onerror=...>`, `<iframe>`, inline tags) is detected by preflight AST inspection (`inspectMarkdownCompatibility`) and routed to Source Mode inside a plain `<textarea>` value (never injected into DOM HTML sinks).
- **No `eval` / `new Function`:** Runtime protocol validation is zero-`eval`, and `@modelcontextprotocol/ext-apps` runs Zod in `jitless` mode (`allowUnsafeEval: false`), enabling strict `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'` CSP without `'unsafe-eval'`.
- **No Automatic External Image Fetching or Uploads:** `CrepeFeature.ImageBlock` is excluded from the build, Milkdown's file drop/paste `uploadConfig` is overridden to a no-op, and Markdown image nodes (`![alt](url)`) trigger Source-Only safeguard mode so opening a document with a tracking pixel (`https://attacker.example/pixel.png`) makes **zero** outbound requests.
- **Safe Link Handling:** Direct navigation inside the editor is prevented. Control-character-obfuscated and dangerous URL schemes (`javascript:`, `data:`, `vbscript:`, `file:`, protocol-relative `//`) are blocked. Only validated `http:` / `https:` links can be delegated to `app.openLink` when the host advertises `openLinks`.
- **Zero External Fonts or CDNs:** All scripts and styles are bundled inline. Resource metadata declares empty `csp: {}` (no `connectDomains`, no `resourceDomains`, no `frameDomains`).

---

## 3. Tenant Isolation & Data Integrity

- **Authenticated User Scoping Only:** Every database query is scoped to `current_user.documents`. `user_id` is never accepted as a tool argument or wire field.
- **Non-Enumerating Not-Found Semantics:** Accessing, updating, renaming, or deleting a missing document ID and another user's document ID return the exact same `not_found` outcome (`"Document not found"`), without leaking `current_revision` or ownership existence.
- **Atomic Optimistic Concurrency:** Mutations execute inside a database transaction acquiring a row lock (`SELECT ... FOR UPDATE` scoped to `user_id` and `id`) and comparing `revision == expected_revision` before incrementing `revision` once.
- **Operational Size Caps:** UTF-8 Markdown payloads above `262,144` bytes (256 KiB), titles above `200` characters or blank after trimming, list page sizes above `50`, and HTTP JSON-RPC request bodies above the configured byte limit (`1 MiB` on `/mcp`) are rejected before persistence.

---

## 4. OAuth 2.1, Token Binding & SSRF Defenses

- **Authorization Code + PKCE (`S256` only):** Implicit and Resource Owner Password grants are disabled. All authorization code requests require `code_challenge_method=S256`.
- **Canonical Resource Binding (RFC 8707):** Grants and access tokens record the canonical `/mcp` resource URI (`APP_BASE_URL + "/mcp"`). Tokens issued without matching canonical resource binding are rejected with `401 invalid_token`.
- **Least-Privilege Scopes:**
  - `documents:read`: Required for `list_documents`, `get_document`, `open_document`, and UI resource reads.
  - `documents:write`: Required for `create_document`, `update_document`, `rename_document`, and permanent `delete_document`.
  - Consent UI explicitly warns that `documents:write` permits permanent document deletion.
  - Refresh requests cannot escalate scopes or alter bound `resource`.
- **Hashed Token & Secret Storage:** Access tokens, authorization codes, refresh tokens, and client secrets are stored hashed (`SHA-256`) in PostgreSQL via Doorkeeper secret hashing, never in plaintext.
- **SSRF-Hardened CIMD Fetching:** When resolving an `https://` Client ID Metadata Document URL:
  - Enforces `https://` scheme, non-root path, no userinfo/query/fragment/dot-segments.
  - Resolves DNS ahead of connection and blocks loopback (`127.0.0.0/8`, `::1`), private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), link-local/cloud metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), and `0.0.0.0/8` addresses, pinning the validated IP for the socket connection to prevent DNS rebinding.
  - Follows **zero** HTTP redirects (`max_redirects = 0`), enforces strict 3-second connect/read timeouts, caps body size at 32 KiB, and verifies `doc["client_id"] == url` and safe `redirect_uris`.
- **Log Redaction & Rate Limiting:** `Authorization` headers, `token`, `refresh_token`, `code`, `code_verifier`, `client_secret`, `password`, and `markdown` bodies are filtered from Rails logs. Authentication, registration, password reset, and `/oauth/register` / `/oauth/token` endpoints are rate-limited via `Rack::Attack`.
