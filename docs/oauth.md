# OAuth 2.1 & Account Identity Specification (`wysiwyg.md`)

## 1. Architecture Overview

`wysiwyg.md` uses **per-server OAuth 2.1 authorization** protecting `/mcp` across both MCP tool calls and UI resource reads (`ui://wysiwyg/editor-v1.html`). Browser account sessions and MCP OAuth tokens are completely separate credentials:

- **Browser Account Session:** Managed by Rails 8 session infrastructure (`HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS), protected by per-form CSRF tokens, with registration, single-use email verification tokens, single-use expiring password reset tokens, and a connected-client grant management UI (`/account/connections`).
- **MCP OAuth 2.1 Endpoint (`/mcp`):** Managed via Doorkeeper `5.9.10` + `MCP::Server::OAuth` (`mcp` `1.13.0`), accepting `Authorization: Bearer <access_token>` headers exclusively. Browser cookies are never accepted for `/mcp` requests.

---

## 2. Discovery Endpoints

### Protected Resource Metadata (RFC 9728)

Served by `MCP::Server::OAuth::ProtectedResourceMetadataMiddleware` at:

- `GET /.well-known/oauth-protected-resource/mcp`

Example response (`APP_BASE_URL=https://wysiwyg.example.com`):

```json
{
  "resource": "https://wysiwyg.example.com/mcp",
  "authorization_servers": ["https://wysiwyg.example.com"],
  "scopes_supported": ["documents:read", "documents:write"],
  "resource_name": "wysiwyg.md",
  "bearer_methods_supported": ["header"]
}
```

### Authorization Server Metadata (RFC 8414)

Served at:

- `GET /.well-known/oauth-authorization-server`

Example response:

```json
{
  "issuer": "https://wysiwyg.example.com",
  "authorization_endpoint": "https://wysiwyg.example.com/oauth/authorize",
  "token_endpoint": "https://wysiwyg.example.com/oauth/token",
  "revocation_endpoint": "https://wysiwyg.example.com/oauth/revoke",
  "registration_endpoint": "https://wysiwyg.example.com/oauth/register",
  "response_types_supported": ["code"],
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "token_endpoint_auth_methods_supported": ["none", "client_secret_basic", "client_secret_post"],
  "code_challenge_methods_supported": ["S256"],
  "scopes_supported": ["documents:read", "documents:write"],
  "client_id_metadata_document_supported": true,
  "authorization_response_iss_parameter_supported": true
}
```

*(Note: `registration_endpoint` is advertised only when legacy Dynamic Client Registration compatibility is enabled; see §5.)*

### `WWW-Authenticate` Challenge (RFC 6750 / RFC 9728)

Unauthenticated requests to `/mcp` receive HTTP `401 Unauthorized`:

```http
WWW-Authenticate: Bearer scope="documents:read documents:write", resource_metadata="https://wysiwyg.example.com/.well-known/oauth-protected-resource/mcp"
```

---

## 3. Authorization Code + PKCE (`S256`) & RFC 8707 Resource Binding

1. **Grant Flows:** Only `authorization_code` and `refresh_token` are enabled. Implicit (`token`) and Resource Owner Password (`password`) grants are disabled.
2. **PKCE Required:** All authorization requests (including public clients) MUST supply `code_challenge` and `code_challenge_method=S256`. Plain PKCE (`plain`) is disabled.
3. **Exact Redirect Matching:** `redirect_uri` is matched byte-for-byte against the client's registered redirect URIs.
4. **State & Issuer Protection:** `state` is preserved verbatim, and authorization redirects append `iss=<APP_BASE_URL>` per RFC 9207 (`authorization_response_iss_parameter_supported: true`) to prevent authorization server mix-up attacks.
5. **Resource Binding (RFC 8707):**
   - `/oauth/authorize` validates `resource` (when supplied, or defaults to the canonical `/mcp` resource only when omitted by older OAuth clients if configured; strict canonical match rejects any foreign `resource` with `invalid_target`) and stores the canonical `resource` URI on the authorization grant.
   - `/oauth/token` verifies that any supplied `resource` matches the grant's bound `resource` (and never widens or alters it on `refresh_token` exchange), persisting `resource` on the issued access token.
   - `TokenVerifier` verifies on every `/mcp` request that `token.resource == canonical_mcp_resource_url`. Tokens minted for any other resource are rejected with `401 invalid_token`.

---

## 4. Scopes & Consent

| Scope | Permitted Operations |
|---|---|
| `documents:read` | `list_documents`, `get_document`, `open_document`, `resources/list`, `resources/read` (`ui://wysiwyg/editor-v1.html`) |
| `documents:write` | `create_document`, `update_document`, `rename_document`, `delete_document` |

- **Consent Disclosure:** When a client requests `documents:write`, the authorization consent screen explicitly informs the user that the client can create, modify, rename, and **permanently delete** their private documents.
- **No Scope Escalation:** Token exchange and refresh requests cannot acquire scopes beyond those approved in the original grant.
- **Revocation:** Tokens can be revoked via `POST /oauth/revoke` (RFC 7009) by the client or immediately by the user from `/account/connections` (revoking all active grants and access/refresh tokens for that client). Password reset also revokes existing browser sessions and optionally/explicitly revokes active tokens per account security rules.

---

## 5. Client Registration Methods

Per the July 2026 MCP authorization specification (`2026-07-28`):

1. **Client ID Metadata Documents (CIMD — Preferred):**
   When `client_id` is a valid `https://` URL with a non-root path and no query, fragment, userinfo, or dot-segments, the server fetches the JSON metadata document using `Oauth::CimdResolver`:
   - Enforces HTTPS, DNS/IP validation blocking private/loopback/link-local/CGNAT ranges (pinning resolved public IP against DNS rebinding), zero redirects, 3-second timeout, and 32 KiB max body.
   - Validates `metadata["client_id"] == client_id`, `client_name`, `redirect_uris`, and public client settings (`token_endpoint_auth_method: "none"`).
2. **Pre-Registered Clients:**
   Operators or users can pre-register OAuth applications with fixed `client_id` and `redirect_uris`.
3. **Legacy Dynamic Client Registration (`POST /oauth/register` — Deprecated Compatibility Path):**
   Provided for MCP hosts that have not yet adopted CIMD. Rate-limited via `Rack::Attack`, restricted to public `authorization_code` + `refresh_token` clients with validated `https://` or loopback `http://` redirect URIs, and disableable via `ALLOW_LEGACY_DCR=false`.
