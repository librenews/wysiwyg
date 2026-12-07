# frozen_string_literal: true

class User < ApplicationRecord
  has_secure_password

  has_many :sessions, dependent: :destroy
  has_many :account_tokens, dependent: :destroy
  has_many :documents, dependent: :destroy

  has_many :access_grants,
    class_name: "Doorkeeper::AccessGrant",
    foreign_key: :resource_owner_id,
    dependent: :delete_all

  has_many :access_tokens,
    class_name: "Doorkeeper::AccessToken",
    foreign_key: :resource_owner_id,
    dependent: :delete_all

  normalizes :email_address, with: ->(e) { e.to_s.strip.downcase }

  validates :email_address,
    presence: true,
    length: { maximum: 320 },
    format: { with: URI::MailTo::EMAIL_REGEXP },
    uniqueness: { case_sensitive: false }

  validates :password, length: { minimum: 8, maximum: 72 }, allow_nil: true

  def email_verified?
    email_verified_at.present?
  end

  def verify_email!
    update!(email_verified_at: Time.current) unless email_verified?
  end

  def revoke_all_oauth_credentials!
    now = Time.current
    access_grants.where(revoked_at: nil).update_all(revoked_at: now)
    access_tokens.where(revoked_at: nil).update_all(revoked_at: now)
  end

  def revoke_oauth_application!(application_id)
    now = Time.current
    access_grants.where(application_id: application_id, revoked_at: nil).update_all(revoked_at: now)
    access_tokens.where(application_id: application_id, revoked_at: nil).update_all(revoked_at: now)
  end
end
