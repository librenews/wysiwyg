#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

echo "==> Running TypeScript composite typecheck..."
npm run typecheck

echo "==> Building single-file MCP UI and standalone HTML bundles..."
npm run build

echo "==> Verifying strict package boundaries and bundle self-containment..."
npm run verify:boundaries

echo "==> Verifying external downstream TypeScript, Node ESM, and Vite consumption..."
npm run verify:downstream

MCP_BUNDLE="${ROOT_DIR}/apps/mcp-editor/dist/editor-v1.html"
STANDALONE_BUNDLE="${ROOT_DIR}/apps/standalone/dist/index.html"

if [ ! -f "${MCP_BUNDLE}" ]; then
  echo "ERROR: Missing compiled MCP UI bundle at ${MCP_BUNDLE}" >&2
  exit 1
fi

if [ ! -f "${STANDALONE_BUNDLE}" ]; then
  echo "ERROR: Missing compiled standalone bundle at ${STANDALONE_BUNDLE}" >&2
  exit 1
fi

echo "==> Release artifacts verified:"
if command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "${MCP_BUNDLE}" "${STANDALONE_BUNDLE}"
elif command -v sha256sum >/dev/null 2>&1; then
  sha256sum "${MCP_BUNDLE}" "${STANDALONE_BUNDLE}"
fi
