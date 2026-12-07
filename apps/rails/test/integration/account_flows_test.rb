# frozen_string_literal: true

require "test_helper"

class AccountFlowsTest < ActionDispatch::IntegrationTest
  setup do
    ActionMailer::Base.deliveries.clear
  end

  test "registration, single-use email verification, generic login errors, and logout headers" do
    post registration_path, params: {
      user: {
        email_address: "  NewUser@Example.TEST ",
        password: "strong-password-123"
      }
    }
    assert_redirected_to account_verification_notice_path

    user = User.find_by!(email_address: "newuser@example.test")
    assert_not user.email_verified?
    assert_equal 1, ActionMailer::Base.deliveries.size

    mail_body = ActionMailer::Base.deliveries.last.body.encoded
    raw_token = mail_body[%r{/email_verification/verify\?token=([A-Za-z0-9_-]+)}, 1]
    assert_not_nil raw_token

    # Raw token is never stored in account_tokens
    assert_nil AccountToken.find_by(token_digest: raw_token)
    assert_not_nil AccountToken.find_by(token_digest: AccountToken.digest_for(raw_token))

    # Consume verification link once
    get consume_email_verification_path(token: raw_token)
    assert_redirected_to root_path
    assert user.reload.email_verified?

    # Replay of single-use verification token fails
    get consume_email_verification_path(token: raw_token)
    assert_redirected_to account_verification_notice_path
    follow_redirect!
    # Already verified redirects to root
    assert_redirected_to root_path

    # Sign out emits Clear-Site-Data and destroys server session
    assert_equal 1, user.sessions.count
    delete session_path
    assert_redirected_to new_session_path
    assert_includes response.headers["Clear-Site-Data"].to_s, '"cookies"'
    assert_equal 0, user.sessions.count

    # Replay of single-use verification token while signed out shows invalid link alert
    get consume_email_verification_path(token: raw_token)
    assert_redirected_to new_session_path
    follow_redirect!
    assert_match(/invalid, expired, or has already been used/i, response.body)

    # Generic login failure error does not reveal whether account exists
    post session_path, params: { email_address: "newuser@example.test", password: "wrong-password" }
    assert_response :unprocessable_entity
    wrong_pw_body = response.body
    assert_includes wrong_pw_body, SessionsController::GENERIC_LOGIN_ERROR

    post session_path, params: { email_address: "nobody@example.test", password: "wrong-password" }
    assert_response :unprocessable_entity
    assert_includes response.body, SessionsController::GENERIC_LOGIN_ERROR

    # Valid sign-in succeeds
    post session_path, params: { email_address: "NEWUSER@example.test", password: "strong-password-123" }
    assert_redirected_to root_path
  end

  test "single-use expiring password reset revokes browser sessions and OAuth tokens" do
    user = User.create!(
      email_address: "resetme@example.test",
      password: "old-password-123",
      email_verified_at: Time.current
    )
    user.sessions.create!(ip_address: "127.0.0.1", user_agent: "TestBrowser")

    app = Doorkeeper::Application.create!(
      name: "Connected Agent",
      uid: "agent-client-1",
      redirect_uri: "http://127.0.0.1:9999/cb",
      scopes: "documents:read documents:write",
      confidential: false
    )
    oauth_token = Doorkeeper::AccessToken.create!(
      application: app,
      resource_owner_id: user.id,
      scopes: "documents:read documents:write",
      expires_in: 3600,
      use_refresh_token: true,
      resource: "http://www.example.com/mcp"
    )

    # Request reset for unknown email returns identical generic notice and sends 0 emails
    post password_resets_path, params: { email_address: "nonexistent@example.test" }
    assert_redirected_to new_session_path
    assert_equal 0, ActionMailer::Base.deliveries.size

    # Request reset for real user returns identical generic notice and sends 1 email
    post password_resets_path, params: { email_address: "resetme@example.test" }
    assert_redirected_to new_session_path
    assert_equal 1, ActionMailer::Base.deliveries.size

    mail_body = ActionMailer::Base.deliveries.last.body.encoded
    raw_token = mail_body[%r{/password_resets/([A-Za-z0-9_-]+)/edit}, 1]
    assert_not_nil raw_token

    patch password_reset_path(raw_token), params: { password: "brand-new-password-456" }
    assert_redirected_to new_session_path

    assert_nil User.authenticate_by(email_address: user.email_address, password: "old-password-123")
    assert_equal user, User.authenticate_by(email_address: user.email_address, password: "brand-new-password-456")
    assert_equal 0, user.sessions.count
    assert oauth_token.reload.revoked?

    # Second attempt with same reset token is rejected
    patch password_reset_path(raw_token), params: { password: "another-password-789" }
    assert_redirected_to new_password_reset_path
  end

  test "expired account tokens are rejected" do
    user = User.create!(email_address: "expired@example.test", password: "valid-password-123")
    raw_token = AccountToken.issue!(user: user, purpose: "email_verification")
    AccountToken.find_by!(token_digest: AccountToken.digest_for(raw_token)).update!(expires_at: 1.minute.ago)

    assert_nil AccountToken.consume!(raw_token, purpose: "email_verification")
    assert_not user.reload.email_verified?
  end

  test "enforces CSRF protection on browser form mutations" do
    original = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true

    post session_path, params: { email_address: "victim@example.test", password: "password123" }
    assert_response :unprocessable_entity
  ensure
    ActionController::Base.allow_forgery_protection = original
  end

  test "connected clients UI lists authorized applications and revokes them" do
    user = User.create!(
      email_address: "owner@example.test",
      password: "valid-password-123",
      email_verified_at: Time.current
    )
    app = Doorkeeper::Application.create!(
      name: "Claude Desktop Test",
      uid: "https://claude.example.test/oauth/client.json",
      redirect_uri: "http://127.0.0.1:4567/callback",
      scopes: "documents:read documents:write",
      confidential: false,
      registration_source: "cimd"
    )
    token = Doorkeeper::AccessToken.create!(
      application: app,
      resource_owner_id: user.id,
      scopes: "documents:read documents:write",
      expires_in: 3600,
      resource: "http://www.example.com/mcp"
    )

    post session_path, params: { email_address: user.email_address, password: "valid-password-123" }
    assert_redirected_to root_path

    get account_connections_path
    assert_response :success
    assert_includes response.body, "Claude Desktop Test"
    assert_includes response.body, "documents:write"

    delete account_connection_path(app.id)
    assert_redirected_to account_connections_path
    assert token.reload.revoked?
  end
end
