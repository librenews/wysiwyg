# frozen_string_literal: true

class Document < ApplicationRecord
  belongs_to :user

  validate :validate_title_rules
  validate :validate_markdown_byte_limit
  validates :revision, numericality: { only_integer: true, greater_than_or_equal_to: 1 }

  def to_protocol_h
    {
      id: id,
      title: title,
      markdown: markdown,
      revision: revision,
      updated_at: updated_at.utc.iso8601
    }
  end

  def to_summary_h
    {
      id: id,
      title: title,
      revision: revision,
      updated_at: updated_at.utc.iso8601
    }
  end

  private

  def validate_title_rules
    if title.nil? || title.strip.empty?
      errors.add(:title, "must not be blank")
      return
    end
    max_chars = WysiwygConfig.max_title_chars
    if title.length > max_chars
      errors.add(:title, "must be at most #{max_chars} characters")
    end
  end

  def validate_markdown_byte_limit
    if markdown.nil?
      errors.add(:markdown, "must be a UTF-8 string")
      return
    end
    unless markdown.encoding == Encoding::UTF_8 || markdown.dup.force_encoding(Encoding::UTF_8).valid_encoding?
      errors.add(:markdown, "must be valid UTF-8")
      return
    end
    max_bytes = WysiwygConfig.max_markdown_bytes
    if markdown.bytesize > max_bytes
      errors.add(:markdown, "exceeds maximum size of #{max_bytes} UTF-8 bytes")
    end
  end
end
