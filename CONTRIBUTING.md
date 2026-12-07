# Contributing to `wysiwyg.md`

`wysiwyg.md` is a general-purpose visual Markdown editing component, MCP Apps (`SEP-1865`) UI adapter, and reference Rails 8 + OAuth 2.1 document service.

---

## Feature Scope Freeze Policy

Following Phase 4.1 (`v0.1.0`), **initial feature scope is frozen**.

### Accepted Upstream Contributions
- **Bug fixes:** Markdown round-trip/serialization defects, cursor/focus/accessibility bugs, state-machine edge cases, race conditions, and browser/host compatibility fixes.
- **Security updates:** CSP/sandbox hardening, XSS/SSRF defenses, OAuth 2.1 / token verification fixes, and dependency vulnerability updates.
- **Generally applicable integration improvements:** Backend-neutral adapter configuration hooks, conformance test expansions, TypeScript/bundler compatibility improvements, and documentation clarifications that benefit any downstream consumer.

### Out of Scope (Maintain in Downstream Applications)
- Consumer-specific product logic, social features, feeds, comments, reactions, folders, multi-user ACL hierarchies, custom domain models, or proprietary authentication flows.
- Features excluded by the MVP architecture (real-time CRDT co-editing, WebSockets, AI inference, file/image uploads, external CDN assets, or React/framework wrappers inside core packages).

---

## Upstream Fix Workflow for Downstream Consumers

When a bug or edge case is discovered while integrating `wysiwyg.md` into a downstream application:

1. **Reproduce Without Downstream Code:** Isolate the issue in the smallest appropriate upstream layer:
   - Protocol/validator or adapter contract issue -> `packages/document-protocol/test/` or `@wysiwyg-md/document-protocol/conformance`
   - Markdown fidelity, state machine, or UI widget issue -> `packages/editor/test/` or `tests/e2e/phase1-standalone.spec.ts`
   - MCP Apps host bridge / tool mapping issue -> `packages/mcp-adapter/test/` or `examples/non-rails-integration/`
   - Reference Rails / OAuth / Streamable HTTP issue -> `apps/rails/test/`
2. **Write a Failing Regression Test First:** Add the reproduction test (and add a fixture to `packages/document-protocol/fixtures/v1-fixtures.json` if it affects cross-language protocol or Markdown fidelity guarantees).
3. **Implement the Fix Respecting Package Boundaries:**
   - `packages/document-protocol` must have zero runtime dependencies.
   - `packages/editor` must never import `@modelcontextprotocol/*`, `@wysiwyg-md/mcp-adapter`, Rails paths, or auth primitives.
   - `packages/mcp-adapter` must never import Milkdown, `@wysiwyg-md/editor`, or Rails specifics.
   - Run `npm run verify:boundaries` and `npm run verify:downstream` to confirm.
4. **Run the Full Verification Suite Before Opening a PR:**
   ```bash
   ./scripts/build-release.sh
   npm test
   npm run verify:downstream
   node --test examples/non-rails-integration/custom-adapter-example.mjs
   ruby apps/rails/bin/rails test
   npx playwright test
   ```
