#!/usr/bin/env bash
set -euo pipefail
if locale -a 2>/dev/null | grep -qi '^C\.UTF-8$'; then
  export LANG="${LANG:-C.UTF-8}"
elif locale -a 2>/dev/null | grep -qi '^en_US\.UTF-8$'; then
  export LANG="${LANG:-en_US.UTF-8}"
fi

# End-to-end PostgreSQL backup & restore drill for wysiwyg.md.
# Creates an isolated temporary drill database, applies Rails migrations,
# seeds a user + multi-revision UTF-8 Markdown document, dumps with pg_dump,
# drops and recreates into a clean target database, restores with pg_restore,
# and verifies exact byte-for-byte Markdown and revision integrity.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RAILS_DIR="${ROOT_DIR}/apps/rails"

if [ -x "/Users/mterenzi/.rbenv/versions/3.4.13/bin/ruby" ]; then
  RUBY_BIN="/Users/mterenzi/.rbenv/versions/3.4.13/bin/ruby"
else
  RUBY_BIN="$(command -v ruby)"
fi

if [ -x "/opt/homebrew/opt/postgresql@17/bin/pg_dump" ]; then
  PG_BIN_DIR="/opt/homebrew/opt/postgresql@17/bin"
elif [ -x "/opt/homebrew/bin/pg_dump" ]; then
  PG_BIN_DIR="/opt/homebrew/bin"
else
  PG_BIN_DIR="$(dirname "$(command -v pg_dump)")"
fi

PG_HOST_ARGS=()
if [ -n "${PGHOST:-}" ]; then
  PG_HOST_ARGS+=("-h" "${PGHOST}")
fi
if [ -n "${PGPORT:-}" ]; then
  PG_HOST_ARGS+=("-p" "${PGPORT}")
fi
if [ -n "${PGUSER:-}" ]; then
  PG_HOST_ARGS+=("-U" "${PGUSER}")
fi

SRC_DB="wysiwyg_md_backup_drill_src_$$"
DST_DB="wysiwyg_md_backup_drill_dst_$$"
DUMP_FILE="$(mktemp "${TMPDIR:-/tmp}/wysiwyg-backup-drill-XXXXXX.dump")"

cleanup() {
  rm -f "${DUMP_FILE}"
  "${PG_BIN_DIR}/dropdb" ${PG_HOST_ARGS[@]+"${PG_HOST_ARGS[@]}"} --if-exists "${SRC_DB}" >/dev/null 2>&1 || true
  "${PG_BIN_DIR}/dropdb" ${PG_HOST_ARGS[@]+"${PG_HOST_ARGS[@]}"} --if-exists "${DST_DB}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "==> [1/5] Creating drill source database ${SRC_DB} and running migrations..."
"${PG_BIN_DIR}/createdb" ${PG_HOST_ARGS[@]+"${PG_HOST_ARGS[@]}"} "${SRC_DB}"

build_db_url() {
  local db_name="$1"
  if [ -n "${DATABASE_URL_BASE:-}" ]; then
    echo "${DATABASE_URL_BASE}/${db_name}"
  else
    echo "postgresql:///${db_name}"
  fi
}

SRC_URL="$(build_db_url "${SRC_DB}")"
DST_URL="$(build_db_url "${DST_DB}")"

RAILS_ENV=production \
DATABASE_URL="${SRC_URL}" \
SECRET_KEY_BASE="drill_secret_key_base_0123456789abcdef0123456789abcdef0123456789abcdef" \
APP_BASE_URL="https://drill.wysiwyg.test" \
"${RUBY_BIN}" "${RAILS_DIR}/bin/rails" db:migrate >/dev/null

echo "==> [2/5] Seeding multi-revision UTF-8 Markdown document..."
EXPECTED_DOC_ID="$(
  RAILS_ENV=production \
  DATABASE_URL="${SRC_URL}" \
  SECRET_KEY_BASE="drill_secret_key_base_0123456789abcdef0123456789abcdef0123456789abcdef" \
  APP_BASE_URL="https://drill.wysiwyg.test" \
  "${RUBY_BIN}" "${RAILS_DIR}/bin/rails" runner '# encoding: utf-8
    user = User.create!(
      email_address: "backup-drill@example.test",
      password: "drill-password-12345",
      email_verified_at: Time.current
    )
    svc = DocumentService.new(user: user)
    created = svc.create(
      title: "Disaster Recovery Spec 🚀",
      markdown: "Recovery Heading\n================\n\n- Initial item\n"
    )
    updated = svc.update(
      id: created[:id],
      markdown: "Recovery Heading\n================\n\n- Verified pg_dump & pg_restore 🧪\n- Preserved 日本語 UTF-8 bytes\n",
      expected_revision: 1
    )
    puts updated[:id]
  '
)"

echo "==> [3/5] Running pg_dump (custom compressed format)..."
"${PG_BIN_DIR}/pg_dump" ${PG_HOST_ARGS[@]+"${PG_HOST_ARGS[@]}"} --format=custom --no-owner --no-privileges --file="${DUMP_FILE}" "${SRC_DB}"

echo "==> [4/5] Restoring dump into clean target database ${DST_DB} via pg_restore..."
"${PG_BIN_DIR}/createdb" ${PG_HOST_ARGS[@]+"${PG_HOST_ARGS[@]}"} "${DST_DB}"
"${PG_BIN_DIR}/pg_restore" ${PG_HOST_ARGS[@]+"${PG_HOST_ARGS[@]}"} --no-owner --no-privileges --dbname="${DST_DB}" "${DUMP_FILE}"

echo "==> [5/5] Verifying restored user, revision, and exact UTF-8 Markdown bytes..."
DRILL_DOC_ID="${EXPECTED_DOC_ID}" \
RAILS_ENV=production \
DATABASE_URL="${DST_URL}" \
SECRET_KEY_BASE="drill_secret_key_base_0123456789abcdef0123456789abcdef0123456789abcdef" \
APP_BASE_URL="https://drill.wysiwyg.test" \
"${RUBY_BIN}" "${RAILS_DIR}/bin/rails" runner '# encoding: utf-8
  user = User.find_by!(email_address: "backup-drill@example.test")
  raise "Email verification state lost" unless user.email_verified?
  doc = DocumentService.new(user: user).get(id: ENV.fetch("DRILL_DOC_ID"))
  raise "Revision mismatch: #{doc[:revision]}" unless doc[:revision] == 2
  raise "Title mismatch: #{doc[:title]}" unless doc[:title] == "Disaster Recovery Spec 🚀"
  expected_md = "Recovery Heading\n================\n\n- Verified pg_dump & pg_restore 🧪\n- Preserved 日本語 UTF-8 bytes\n"
  raise "Markdown byte mismatch after restore" unless doc[:markdown].bytes == expected_md.bytes
  puts "BACKUP_RESTORE_DRILL_OK doc=#{doc[:id]} rev=#{doc[:revision]} bytes=#{doc[:markdown].bytesize}"
'
