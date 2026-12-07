# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1: Build self-contained single-file MCP UI & standalone HTML bundles
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS ui-builder

WORKDIR /build

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/document-protocol/package.json packages/document-protocol/
COPY packages/editor/package.json packages/editor/
COPY packages/mcp-adapter/package.json packages/mcp-adapter/
COPY apps/mcp-editor/package.json apps/mcp-editor/
COPY apps/standalone/package.json apps/standalone/

RUN npm ci

COPY packages/ packages/
COPY apps/mcp-editor/ apps/mcp-editor/
COPY apps/standalone/ apps/standalone/
COPY scripts/verify-boundaries.mjs scripts/verify-boundaries.mjs

RUN npm run typecheck && \
    npm run build && \
    npm run verify:boundaries

# ---------------------------------------------------------------------------
# Stage 2: Build Ruby gems (no compilers shipped to final runtime image)
# ---------------------------------------------------------------------------
FROM ruby:3.4.13-slim-bookworm AS gem-builder

RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y build-essential libpq-dev libyaml-dev pkg-config && \
    rm -rf /var/lib/apt/lists/*

ENV BUNDLE_DEPLOYMENT="1" \
    BUNDLE_PATH="/usr/local/bundle" \
    BUNDLE_WITHOUT="development:test"

WORKDIR /app/apps/rails

COPY apps/rails/Gemfile apps/rails/Gemfile.lock ./
RUN bundle install && \
    rm -rf ~/.bundle/ "${BUNDLE_PATH}"/ruby/*/cache "${BUNDLE_PATH}"/ruby/*/bundler/gems/*/.git

# ---------------------------------------------------------------------------
# Stage 3: Minimal production runtime (Ruby + libpq only — zero Node/Redis)
# ---------------------------------------------------------------------------
FROM ruby:3.4.13-slim-bookworm AS runtime

RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y libpq5 libyaml-0-2 ca-certificates curl && \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

ENV LANG="C.UTF-8" \
    LC_ALL="C.UTF-8" \
    RAILS_ENV="production" \
    RAILS_LOG_TO_STDOUT="true" \
    RAILS_SERVE_STATIC_FILES="true" \
    BUNDLE_DEPLOYMENT="1" \
    BUNDLE_PATH="/usr/local/bundle" \
    BUNDLE_WITHOUT="development:test" \
    MCP_EDITOR_BUNDLE_PATH="/app/ui/editor-v1.html" \
    PORT="3000"

RUN groupadd --system --gid 1000 wysiwyg && \
    useradd wysiwyg --uid 1000 --gid 1000 --create-home --shell /bin/bash

WORKDIR /app/apps/rails

COPY --from=gem-builder /usr/local/bundle /usr/local/bundle
COPY --chown=wysiwyg:wysiwyg apps/rails /app/apps/rails
COPY --from=ui-builder --chown=wysiwyg:wysiwyg /build/apps/mcp-editor/dist/editor-v1.html /app/ui/editor-v1.html
COPY --from=ui-builder --chown=wysiwyg:wysiwyg /build/apps/standalone/dist/index.html /app/apps/rails/public/standalone/index.html

RUN chmod +x /app/apps/rails/bin/* && \
    SECRET_KEY_BASE_DUMMY=1 APP_BASE_URL=https://build.invalid bundle exec rails assets:precompile

USER 1000:1000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/healthz || exit 1

ENTRYPOINT ["/app/apps/rails/bin/docker-entrypoint"]
CMD ["bundle", "exec", "puma", "-C", "config/puma.rb"]
