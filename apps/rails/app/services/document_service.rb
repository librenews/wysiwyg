# frozen_string_literal: true

require "base64"
require "json"

class DocumentService
  UUID_REGEX = /\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/i.freeze
  SAFE_JS_MAX_INTEGER = 9_007_199_254_740_991

  ERROR_CODES = %w[
    not_found
    forbidden
    conflict
    invalid_input
    too_large
    unauthenticated
    unavailable
    unknown
  ].freeze

  class DomainError < StandardError
    attr_reader :code, :current_revision

    def initialize(code:, message:, current_revision: nil)
      raise ArgumentError, "Unknown error code: #{code}" unless ERROR_CODES.include?(code.to_s)

      super(message)
      @code = code.to_s
      @current_revision = current_revision
    end

    def to_structured_h
      err = { code: code, message: message }
      err[:current_revision] = current_revision unless current_revision.nil?
      { error: err }
    end
  end

  def initialize(user:)
    raise DomainError.new(code: "unauthenticated", message: "Authentication required") unless user.is_a?(User)

    @user = user
  end

  def create(title:, markdown: "")
    normalized_title = normalize_and_validate_title!(title)
    validated_md = validate_markdown!(markdown.nil? ? "" : markdown)

    doc = @user.documents.create!(
      title: normalized_title,
      markdown: validated_md,
      revision: 1
    )
    doc.to_protocol_h
  end

  def list(limit: nil, cursor: nil)
    page_limit = normalize_limit!(limit)
    cursor_time, cursor_id = decode_cursor!(cursor)

    scope = @user.documents.order(updated_at: :desc, id: :desc)
    if cursor_time && cursor_id
      scope = scope.where(
        "(updated_at < :ts) OR (updated_at = :ts AND id < :id)",
        ts: cursor_time,
        id: cursor_id
      )
    end

    records = scope.limit(page_limit + 1).to_a
    has_more = records.length > page_limit
    page_items = has_more ? records.first(page_limit) : records
    next_cursor = if has_more
      last = page_items.last
      encode_cursor(last.updated_at, last.id)
    end

    {
      documents: page_items.map(&:to_summary_h),
      next_cursor: next_cursor
    }
  end

  def get(id:)
    doc = find_owned_document!(id)
    doc.to_protocol_h
  end

  def update(id:, markdown:, expected_revision:)
    rev = validate_expected_revision!(expected_revision)
    validated_md = validate_markdown!(markdown)

    Document.transaction do
      doc = lock_owned_document!(id)
      if doc.revision != rev
        raise DomainError.new(
          code: "conflict",
          message: "Document has changed since revision #{rev}",
          current_revision: doc.revision
        )
      end

      # No-op save at current revision returns unchanged state per §5
      return doc.to_protocol_h if doc.markdown == validated_md

      doc.update!(
        markdown: validated_md,
        revision: doc.revision + 1,
        updated_at: Time.current
      )
      doc.to_protocol_h
    end
  end

  def rename(id:, title:, expected_revision:)
    rev = validate_expected_revision!(expected_revision)
    normalized_title = normalize_and_validate_title!(title)

    Document.transaction do
      doc = lock_owned_document!(id)
      if doc.revision != rev
        raise DomainError.new(
          code: "conflict",
          message: "Document has changed since revision #{rev}",
          current_revision: doc.revision
        )
      end

      return doc.to_protocol_h if doc.title == normalized_title

      doc.update!(
        title: normalized_title,
        revision: doc.revision + 1,
        updated_at: Time.current
      )
      doc.to_protocol_h
    end
  end

  def delete(id:, expected_revision:, confirm:)
    unless confirm == true
      raise DomainError.new(
        code: "invalid_input",
        message: "Permanent document deletion requires confirm: true"
      )
    end
    rev = validate_expected_revision!(expected_revision)

    Document.transaction do
      doc = lock_owned_document!(id)
      if doc.revision != rev
        raise DomainError.new(
          code: "conflict",
          message: "Document has changed since revision #{rev}",
          current_revision: doc.revision
        )
      end

      deleted_id = doc.id
      doc.destroy!
      { id: deleted_id, deleted: true }
    end
  end

  private

  # Always return identical not_found for invalid UUIDs, missing docs, and other users' docs
  def find_owned_document!(id)
    str_id = validate_id_argument!(id)
    unless UUID_REGEX.match?(str_id)
      raise DomainError.new(code: "not_found", message: "Document not found")
    end

    doc = @user.documents.find_by(id: str_id)
    raise DomainError.new(code: "not_found", message: "Document not found") unless doc

    doc
  end

  def lock_owned_document!(id)
    str_id = validate_id_argument!(id)
    unless UUID_REGEX.match?(str_id)
      raise DomainError.new(code: "not_found", message: "Document not found")
    end

    doc = @user.documents.lock("FOR UPDATE").find_by(id: str_id)
    raise DomainError.new(code: "not_found", message: "Document not found") unless doc

    doc
  end

  def validate_id_argument!(id)
    unless id.is_a?(String) && !id.strip.empty? && id.length <= 255
      raise DomainError.new(code: "invalid_input", message: "id must be a non-empty string")
    end

    id
  end

  def normalize_and_validate_title!(title)
    unless title.is_a?(String)
      raise DomainError.new(code: "invalid_input", message: "Title must be a string")
    end

    trimmed = title.strip
    if trimmed.empty?
      raise DomainError.new(code: "invalid_input", message: "Title must not be blank")
    end

    max_chars = WysiwygConfig.max_title_chars
    if trimmed.length > max_chars
      raise DomainError.new(code: "invalid_input", message: "Title must be at most #{max_chars} characters")
    end

    trimmed
  end

  def validate_markdown!(markdown)
    unless markdown.is_a?(String)
      raise DomainError.new(code: "invalid_input", message: "Markdown must be a string")
    end

    str = markdown.encoding == Encoding::UTF_8 ? markdown : markdown.dup.force_encoding(Encoding::UTF_8)
    unless str.valid_encoding?
      raise DomainError.new(code: "invalid_input", message: "Markdown must be valid UTF-8")
    end

    max_bytes = WysiwygConfig.max_markdown_bytes
    if str.bytesize > max_bytes
      raise DomainError.new(
        code: "too_large",
        message: "Markdown exceeds maximum size of #{max_bytes} UTF-8 bytes"
      )
    end

    str
  end

  def validate_expected_revision!(expected_revision)
    unless expected_revision.is_a?(Integer) && expected_revision >= 1 && expected_revision <= SAFE_JS_MAX_INTEGER
      raise DomainError.new(
        code: "invalid_input",
        message: "expected_revision must be a positive integer"
      )
    end

    expected_revision
  end

  def normalize_limit!(limit)
    return WysiwygConfig.default_list_limit if limit.nil?

    max_limit = WysiwygConfig.max_list_limit
    unless limit.is_a?(Integer) && limit >= 1 && limit <= max_limit
      raise DomainError.new(
        code: "invalid_input",
        message: "limit must be an integer between 1 and #{max_limit}"
      )
    end

    limit
  end

  def encode_cursor(timestamp, id)
    payload = JSON.generate({
      u: timestamp.utc.iso8601(6),
      id: id
    })
    Base64.urlsafe_encode64(payload, padding: false)
  end

  def decode_cursor!(cursor)
    return [nil, nil] if cursor.nil?

    unless cursor.is_a?(String) && !cursor.empty? && cursor.length <= 512
      raise DomainError.new(code: "invalid_input", message: "Invalid pagination cursor")
    end

    decoded = Base64.urlsafe_decode64(cursor)
    parsed = JSON.parse(decoded)
    unless parsed.is_a?(Hash) && parsed.keys.sort == ["id", "u"]
      raise DomainError.new(code: "invalid_input", message: "Invalid pagination cursor")
    end

    ts = Time.iso8601(parsed["u"].to_s)
    id = parsed["id"].to_s
    unless UUID_REGEX.match?(id)
      raise DomainError.new(code: "invalid_input", message: "Invalid pagination cursor")
    end

    [ts, id]
  rescue ArgumentError, JSON::ParserError
    raise DomainError.new(code: "invalid_input", message: "Invalid pagination cursor")
  end
end
