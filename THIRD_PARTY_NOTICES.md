# Third-Party Open-Source Notices (`wysiwyg.md`)

`wysiwyg.md` is released under the [MIT License](./LICENSE).

All runtime Ruby libraries in `apps/rails/Gemfile.lock` and all JavaScript/CSS packages bundled into `apps/mcp-editor/dist/editor-v1.html` and `apps/standalone/dist/index.html` use permissive open-source licenses compatible with MIT distribution (MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Ruby). No GPL or AGPL dependencies are included.

---

## Bundled Frontend & MCP UI Dependencies (`package-lock.json`)

| Package | Version | License | Upstream |
|---|---|---|---|
| `@milkdown/crepe` | `7.24.0` | MIT | https://github.com/Milkdown/milkdown |
| `@milkdown/kit` | `7.24.0` | MIT | https://github.com/Milkdown/milkdown |
| `prosemirror-*` (`model`, `state`, `view`, `transform`, `commands`, `keymap`, `history`, `inputrules`, `schema-list`, `tables`, `dropcursor`, `gapcursor`) | transitive (`@milkdown/kit`) | MIT | https://github.com/ProseMirror |
| `@codemirror/*` (`state`, `view`, `commands`, `language`, `autocomplete`, `lint`, `search`) | transitive (`@milkdown/crepe`) | MIT | https://github.com/codemirror |
| `@modelcontextprotocol/ext-apps` | `2.0.4` | MIT | https://github.com/modelcontextprotocol/ext-apps |
| `@modelcontextprotocol/sdk` / `@modelcontextprotocol/core` | transitive (`ext-apps`) | MIT | https://github.com/modelcontextprotocol/typescript-sdk |
| `zod` | transitive (`ext-apps`) | MIT | https://github.com/colinhacks/zod |
| `unified` | `11.1.0` | MIT | https://github.com/unifiedjs/unified |
| `remark-parse` | `11.0.0` | MIT | https://github.com/remarkjs/remark |
| `remark-gfm` | `4.0.1` | MIT | https://github.com/remarkjs/remark-gfm |
| `mdast-util-*` / `micromark*` | transitive (`remark-*`) | MIT | https://github.com/syntax-tree / https://github.com/micromark |

### Build & Test Tooling Only (Not Shipped in Runtime Artifacts)

| Package | Version | License |
|---|---|---|
| `typescript` | `5.9.3` | Apache-2.0 |
| `vite` | `8.4.1` | MIT |
| `vite-plugin-singlefile` | `2.3.4` | MIT |
| `vitest` | `5.1.2` | MIT |
| `jsdom` | `29.0.2` | MIT |
| `ajv` / `ajv-formats` | `8.18.0` / `3.0.1` | MIT |
| `@playwright/test` | `1.65.2` | Apache-2.0 |

---

## Hosted Rails Reference Backend Dependencies (`apps/rails/Gemfile.lock`)

| Gem | Version | License | Upstream |
|---|---|---|---|
| `rails` (`activesupport`, `activerecord`, `activemodel`, `actionpack`, `actionview`, `actionmailer`, `activejob`, `railties`) | `8.1.4.1` | MIT | https://github.com/rails/rails |
| `mcp` (Official Ruby MCP SDK) | `1.13.0` | MIT | https://github.com/modelcontextprotocol/ruby-sdk |
| `doorkeeper` | `5.9.10` | MIT | https://github.com/doorkeeper-gem/doorkeeper |
| `pg` | `1.7.1` | BSD-2-Clause / Ruby | https://github.com/ged/ruby-pg |
| `puma` | `8.1.4` | BSD-3-Clause | https://github.com/puma/puma |
| `bcrypt` | `3.1.22` | MIT | https://github.com/bcrypt-ruby/bcrypt-ruby |
| `rack-attack` | `6.8.0` | MIT | https://github.com/rack/rack-attack |
| `propshaft` | `1.3.2` | MIT | https://github.com/rails/propshaft |
| `bootsnap` | `1.26.2` | MIT | https://github.com/Shopify/bootsnap |
| `json-schema` | transitive (`mcp`) | MIT | https://github.com/voxpupuli/json-schema |
| `faraday` (dev/test) | `2.15.1` | MIT | https://github.com/lostisland/faraday |
| `bundler-audit` (dev/test) | `0.9.3` | GPL-3.0-or-later (CLI audit tool only; excluded from production runtime via `BUNDLE_WITHOUT=development:test`) | https://github.com/rubysec/bundler-audit |
