#!/usr/bin/env bash
set -euo pipefail

# Operational HTTP smoke test against a running wysiwyg.md deployment (or an ephemeral local instance).
# Usage:
#   ./scripts/smoke-test.sh                       # boots ephemeral local Rails server & verifies endpoints
#   SMOKE_BASE_URL=https://wysiwyg.example.com ./scripts/smoke-test.sh

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RAILS_DIR="${ROOT_DIR}/apps/rails"

if [ -x "/Users/mterenzi/.rbenv/versions/3.4.13/bin/ruby" ]; then
  RUBY_BIN="/Users/mterenzi/.rbenv/versions/3.4.13/bin/ruby"
else
  RUBY_BIN="$(command -v ruby)"
fi

SERVER_PID=""
cleanup() {
  if [ -n "${SERVER_PID}" ]; then
    kill "${SERVER_PID}" >/dev/null 2>&1 || true
    wait "${SERVER_PID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ -z "${SMOKE_BASE_URL:-}" ]; then
  PORT="$("${RUBY_BIN}" -rsocket -e 's = TCPServer.new("127.0.0.1", 0); puts s.addr[1]; s.close')"
  SMOKE_BASE_URL="http://127.0.0.1:${PORT}"
  echo "==> Booting ephemeral Rails server at ${SMOKE_BASE_URL}..."
  APP_BASE_URL="${SMOKE_BASE_URL}" "${RUBY_BIN}" "${RAILS_DIR}/bin/rails" server -b 127.0.0.1 -p "${PORT}" >/dev/null 2>&1 &
  SERVER_PID="$!"

  for _ in $(seq 1 30); do
    if curl -fsS "${SMOKE_BASE_URL}/healthz" >/dev/null 2>&1; then
      break
    fi
    sleep 0.3
  done
fi

echo "==> Checking /healthz..."
HEALTH="$(curl -fsS "${SMOKE_BASE_URL}/healthz")"
echo "    ${HEALTH}"
echo "${HEALTH}" | grep -q '"status":"ok"'

echo "==> Checking RFC 9728 Protected Resource Metadata..."
PRM="$(curl -fsS "${SMOKE_BASE_URL}/.well-known/oauth-protected-resource/mcp")"
echo "${PRM}" | grep -q '"resource":'
echo "${PRM}" | grep -q '"documents:read"'

echo "==> Checking RFC 8414 OAuth Authorization Server Metadata..."
ASM="$(curl -fsS "${SMOKE_BASE_URL}/.well-known/oauth-authorization-server")"
echo "${ASM}" | grep -q '"S256"'
echo "${ASM}" | grep -q '"client_id_metadata_document_supported":true'

echo "==> Checking unauthenticated /mcp 401 WWW-Authenticate challenge..."
MCP_STATUS="$(curl -s -o /dev/null -w '%{http_code}' -X POST "${SMOKE_BASE_URL}/mcp" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')"
if [ "${MCP_STATUS}" != "401" ]; then
  echo "ERROR: Expected 401 from unauthenticated /mcp, got ${MCP_STATUS}" >&2
  exit 1
fi

echo "==> SMOKE_TEST_OK (${SMOKE_BASE_URL})"
