# frozen_string_literal: true

require "digest"

class AccountToken < ApplicationRecord
  PURPOSES = %w[email_verification password_reset].freeze
  TTLS = {
    "email_verification" => 24.hours,
    "password_reset" => 30.minutes
  }.freeze

  belongs_to :user

  validates :purpose, inclusion: { in: PURPOSES }
  validates :token_digest, presence: true, uniqueness: true
  validates :expires_at, presence: true

  def self.digest_for(raw_token)
    Digest::SHA256.hexdigest(raw_token.to_s)
  end

  # Issues a fresh single-use expiring token, invalidating any prior unconsumed tokens
  # of the same purpose for this user. Returns the plaintext token (never persisted).
  def self.issue!(user:, purpose:)
    raise ArgumentError, "Unsupported token purpose: #{purpose}" unless PURPOSES.include?(purpose.to_s)

    raw_token = SecureRandom.urlsafe_base64(32)
    digest = digest_for(raw_token)
    ttl = TTLS.fetch(purpose.to_s)

    transaction do
      where(user_id: user.id, purpose: purpose.to_s, consumed_at: nil).update_all(consumed_at: Time.current)
      create!(
        user: user,
        purpose: purpose.to_s,
        token_digest: digest,
        expires_at: Time.current + ttl
      )
    end

    raw_token
  end

  # Atomically validates and consumes a single-use token. Returns the owning User or nil.
  def self.consume!(raw_token, purpose:)
    return nil if raw_token.to_s.strip.empty?

    digest = digest_for(raw_token)
    transaction do
      record = lock("FOR UPDATE").find_by(token_digest: digest, purpose: purpose.to_s)
      return nil if record.nil?
      return nil if record.consumed_at.present?
      return nil if record.expires_at <= Time.current

      record.update!(consumed_at: Time.current)
      record.user
    end
  end
end
