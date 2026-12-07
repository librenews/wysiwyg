# frozen_string_literal: true

require "test_helper"

class DocumentServiceTest < ActiveSupport::TestCase
  setup do
    @alice = User.create!(
      email_address: "alice@example.test",
      password: "correct-horse-battery-staple",
      email_verified_at: Time.current
    )
    @bob = User.create!(
      email_address: "bob@example.test",
      password: "correct-horse-battery-staple",
      email_verified_at: Time.current
    )
    @alice_service = DocumentService.new(user: @alice)
    @bob_service = DocumentService.new(user: @bob)
  end

  test "requires an authenticated User instance" do
    err = assert_raises(DocumentService::DomainError) do
      DocumentService.new(user: nil)
    end
    assert_equal "unauthenticated", err.code
  end

  test "full CRUD lifecycle and revision monotonicity" do
    created = @alice_service.create(title: "  Architecture Plan  ", markdown: "# Plan\n\nInitial draft.\n")
    assert_equal "Architecture Plan", created[:title]
    assert_equal "# Plan\n\nInitial draft.\n", created[:markdown]
    assert_equal 1, created[:revision]
    assert_match DocumentService::UUID_REGEX, created[:id]
    assert_nothing_raised { Time.iso8601(created[:updated_at]) }
    assert_equal %i[id markdown revision title updated_at], created.keys.sort

    fetched = @alice_service.get(id: created[:id])
    assert_equal created, fetched

    # No-op save at current revision preserves revision without incrementing
    noop = @alice_service.update(
      id: created[:id],
      markdown: "# Plan\n\nInitial draft.\n",
      expected_revision: 1
    )
    assert_equal 1, noop[:revision]
    assert_equal created[:updated_at], noop[:updated_at]

    # Changing save increments revision by 1
    updated = @alice_service.update(
      id: created[:id],
      markdown: "# Plan\n\nRevised draft.\n",
      expected_revision: 1
    )
    assert_equal 2, updated[:revision]
    assert_equal "# Plan\n\nRevised draft.\n", updated[:markdown]

    # Stale save fails with conflict and current_revision EVEN if markdown matches current state
    stale_err = assert_raises(DocumentService::DomainError) do
      @alice_service.update(
        id: created[:id],
        markdown: "# Plan\n\nRevised draft.\n",
        expected_revision: 1
      )
    end
    assert_equal "conflict", stale_err.code
    assert_equal 2, stale_err.current_revision

    # Rename increments revision
    renamed = @alice_service.rename(
      id: created[:id],
      title: "Architecture Plan v2",
      expected_revision: 2
    )
    assert_equal "Architecture Plan v2", renamed[:title]
    assert_equal 3, renamed[:revision]

    # Delete requires confirm: true and matching expected_revision
    confirm_err = assert_raises(DocumentService::DomainError) do
      @alice_service.delete(id: created[:id], expected_revision: 3, confirm: false)
    end
    assert_equal "invalid_input", confirm_err.code

    stale_delete_err = assert_raises(DocumentService::DomainError) do
      @alice_service.delete(id: created[:id], expected_revision: 2, confirm: true)
    end
    assert_equal "conflict", stale_delete_err.code
    assert_equal 3, stale_delete_err.current_revision

    deleted = @alice_service.delete(id: created[:id], expected_revision: 3, confirm: true)
    assert_equal({ id: created[:id], deleted: true }, deleted)

    missing_err = assert_raises(DocumentService::DomainError) do
      @alice_service.get(id: created[:id])
    end
    assert_equal "not_found", missing_err.code
  end

  test "enforces title length and UTF-8 256 KiB markdown byte limits" do
    blank_err = assert_raises(DocumentService::DomainError) do
      @alice_service.create(title: "   \t\n  ", markdown: "ok")
    end
    assert_equal "invalid_input", blank_err.code

    max_title_doc = @alice_service.create(title: "T" * 200, markdown: "")
    assert_equal 200, max_title_doc[:title].length

    long_title_err = assert_raises(DocumentService::DomainError) do
      @alice_service.create(title: "T" * 201, markdown: "")
    end
    assert_equal "invalid_input", long_title_err.code

    # Multi-byte UTF-8 ("🚀" is 4 bytes): 65,536 * 4 = 262,144 exact bytes
    exact_limit_md = "🚀" * 65_536
    assert_equal 262_144, exact_limit_md.bytesize
    exact_doc = @alice_service.create(title: "Exact 256 KiB", markdown: exact_limit_md)
    assert_equal 262_144, exact_doc[:markdown].bytesize

    over_limit_md = "#{exact_limit_md}a"
    assert_equal 262_145, over_limit_md.bytesize
    too_large_err = assert_raises(DocumentService::DomainError) do
      @alice_service.create(title: "Over 256 KiB", markdown: over_limit_md)
    end
    assert_equal "too_large", too_large_err.code
  end

  test "deterministic cursor pagination ordered by updated_at desc then id desc" do
    created_ids = []
    base_time = Time.utc(2026, 12, 7, 12, 0, 0)

    5.times do |idx|
      doc = @alice.documents.create!(
        title: "Doc #{idx}",
        markdown: "Body #{idx}",
        revision: 1,
        created_at: base_time + (idx / 2).seconds,
        updated_at: base_time + (idx / 2).seconds
      )
      created_ids << doc.id
    end

    page1 = @alice_service.list(limit: 2)
    assert_equal 2, page1[:documents].length
    assert_not_nil page1[:next_cursor]
    assert(page1[:documents].all? { |d| d.keys.sort == %i[id revision title updated_at] })

    page2 = @alice_service.list(limit: 2, cursor: page1[:next_cursor])
    assert_equal 2, page2[:documents].length
    assert_not_nil page2[:next_cursor]

    page3 = @alice_service.list(limit: 2, cursor: page2[:next_cursor])
    assert_equal 1, page3[:documents].length
    assert_nil page3[:next_cursor]

    seen_ids = (page1[:documents] + page2[:documents] + page3[:documents]).map { |d| d[:id] }
    assert_equal 5, seen_ids.uniq.length
    assert_equal created_ids.sort, seen_ids.sort

    bad_cursor_err = assert_raises(DocumentService::DomainError) do
      @alice_service.list(limit: 2, cursor: "not-valid-base64-json!!")
    end
    assert_equal "invalid_input", bad_cursor_err.code
  end

  test "strict multi-tenant isolation returns indistinguishable not_found without leaking revision" do
    alice_doc = @alice_service.create(title: "Alice Private Notes", markdown: "Confidential")
    @alice_service.update(id: alice_doc[:id], markdown: "Confidential v2", expected_revision: 1)

    missing_uuid = "00000000-0000-4000-8000-000000000000"
    missing_err = assert_raises(DocumentService::DomainError) { @bob_service.get(id: missing_uuid) }

    [
      -> { @bob_service.get(id: alice_doc[:id]) },
      -> { @bob_service.get(id: "opaque_non_uuid_id") },
      -> { @bob_service.update(id: alice_doc[:id], markdown: "Overwrite", expected_revision: 2) },
      -> { @bob_service.rename(id: alice_doc[:id], title: "Hijack", expected_revision: 2) },
      -> { @bob_service.delete(id: alice_doc[:id], expected_revision: 2, confirm: true) }
    ].each do |attempt|
      err = assert_raises(DocumentService::DomainError, &attempt)
      assert_equal "not_found", err.code
      assert_equal missing_err.message, err.message
      assert_nil err.current_revision
      assert_equal({ error: { code: "not_found", message: "Document not found" } }, err.to_structured_h)
    end

    assert_empty @bob_service.list[:documents]
    assert_equal "Confidential v2", @alice_service.get(id: alice_doc[:id])[:markdown]
  end

  test "conforms to shared cross-language Document Protocol v1 fixtures" do
    fixtures_path = Rails.root.join("../../packages/document-protocol/fixtures/v1-fixtures.json")
    fixtures = JSON.parse(File.read(fixtures_path, encoding: Encoding::UTF_8))

    assert_equal WysiwygConfig.max_title_chars, fixtures.dig("limits", "max_title_chars")
    assert_equal WysiwygConfig.max_markdown_bytes, fixtures.dig("limits", "max_markdown_bytes")
    assert_equal WysiwygConfig.default_list_limit, fixtures.dig("limits", "default_list_limit")
    assert_equal WysiwygConfig.max_list_limit, fixtures.dig("limits", "max_list_limit")

    fixtures.fetch("valid_documents").each do |entry|
      sample = entry.fetch("document")
      created = @alice_service.create(title: sample.fetch("title"), markdown: sample.fetch("markdown"))
      assert_equal sample.fetch("title"), created[:title], "Failed title round-trip for #{entry['name']}"
      assert_equal sample.fetch("markdown"), created[:markdown], "Failed markdown round-trip for #{entry['name']}"
    end

    # All Markdown fidelity fixtures (including CRLF, front matter, raw HTML, directives, images)
    # must round-trip byte-for-byte in PostgreSQL storage without server-side rewriting
    fixtures.fetch("markdown_fidelity_fixtures").each do |entry|
      raw_md = entry.fetch("markdown")
      created = @alice_service.create(title: "Fixture #{entry.fetch('name')}", markdown: raw_md)
      loaded = @alice_service.get(id: created[:id])
      assert_equal raw_md.bytes, loaded[:markdown].bytes, "Byte mismatch for #{entry['name']}"
    end

    fixtures.fetch("tool_error_examples").each do |entry|
      err_obj = entry.fetch("payload").fetch("error")
      domain_err = DocumentService::DomainError.new(
        code: err_obj.fetch("code"),
        message: err_obj.fetch("message"),
        current_revision: err_obj["current_revision"]
      )
      expected_sym = {
        error: {
          code: err_obj.fetch("code"),
          message: err_obj.fetch("message")
        }.tap { |h| h[:current_revision] = err_obj["current_revision"] if err_obj.key?("current_revision") }
      }
      assert_equal expected_sym, domain_err.to_structured_h
    end
  end
end
