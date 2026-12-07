# frozen_string_literal: true

require "test_helper"
require "base64"
require "digest"
require "uri"

class OauthAndResourceProtectionTest < ActionDispatch::IntegrationTest
  setup do
    https! true
    @verified_user = User.create!(
      email_address: "verified@example.test",
      password: "secure-password-123",
      email_verified_at: Time.current
    )
    @unverified_user = User.create!(
      email_address: "unverified@example.test",
      password: "secure-password-123",
      email_verified_at: nil
    )
    @cimd_client_id = "https://agent-host.example.test/oauth/client.json"
    @callback_uri = "http://127.0.0.1:53123/oauth/callback"

    Oauth::CimdResolver.test_dns_resolver = ->(_host) { ["93.184.216.34"] }
    Oauth::CimdResolver.test_fetcher = ->(url) {
      JSON.generate(
        client_id: url,
        client_name: "Reference MCP Host",
        token_endpoint_auth_method: "none",
        redirect_uris: [@callback_uri]
      )
    }
  end

  teardown do
    Oauth::CimdResolver.test_fetcher = nil
    Oauth::CimdResolver.test_dns_resolver = nil
  end

  test "unauthenticated /mcp emits RFC 9728 WWW-Authenticate challenge and discovery endpoints conform" do
    post "/mcp",
      params: JSON.generate(jsonrpc: "2.0", id: 1, method: "tools/list"),
      headers: { "CONTENT_TYPE" => "application/json", "ACCEPT" => "application/json, text/event-stream" }

    assert_response :unauthorized
    www_auth = response.headers["WWW-Authenticate"].to_s
    assert_includes www_auth, "Bearer"
    assert_includes www_auth, 'resource_metadata="https://www.example.com/.well-known/oauth-protected-resource/mcp"'

    get "/.well-known/oauth-protected-resource/mcp"
    assert_response :success
    prm = JSON.parse(response.body)
    assert_equal "https://www.example.com/mcp", prm["resource"]
    assert_equal ["https://www.example.com"], prm["authorization_servers"]
    assert_equal %w[documents:read documents:write], prm["scopes_supported"]
    assert_equal ["header"], prm["bearer_methods_supported"]

    get "/.well-known/oauth-authorization-server"
    assert_response :success
    asm = JSON.parse(response.body)
    assert_equal "https://www.example.com", asm["issuer"]
    assert_equal "https://www.example.com/oauth/authorize", asm["authorization_endpoint"]
    assert_equal "https://www.example.com/oauth/token", asm["token_endpoint"]
    assert_equal "https://www.example.com/oauth/revoke", asm["revocation_endpoint"]
    assert_equal ["S256"], asm["code_challenge_methods_supported"]
    assert_equal true, asm["client_id_metadata_document_supported"]
  end

  test "browser session cookie alone is rejected on /mcp" do
    post session_path, params: { email_address: @verified_user.email_address, password: "secure-password-123" }
    assert_redirected_to root_path

    post "/mcp",
      params: JSON.generate(jsonrpc: "2.0", id: 1, method: "tools/list"),
      headers: { "CONTENT_TYPE" => "application/json", "ACCEPT" => "application/json, text/event-stream" }

    assert_response :unauthorized
  end

  test "unverified email user cannot authorize OAuth clients" do
    post session_path, params: { email_address: @unverified_user.email_address, password: "secure-password-123" }
    assert_redirected_to root_path

    verifier, challenge = generate_pkce_pair
    _ = verifier

    get "/oauth/authorize", params: {
      response_type: "code",
      client_id: @cimd_client_id,
      redirect_uri: @callback_uri,
      scope: "documents:read",
      state: "state-unverified",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "https://www.example.com/mcp"
    }

    assert_redirected_to account_verification_notice_path(return_to: request.fullpath)
  end

  test "full OAuth 2.1 CIMD + PKCE S256 + RFC 8707 resource + RFC 9207 iss + refresh rotation + revocation" do
    post session_path, params: { email_address: @verified_user.email_address, password: "secure-password-123" }
    assert_redirected_to root_path

    verifier, challenge = generate_pkce_pair

    # 1. Consent screen displays client identity and permanent deletion disclosure for documents:write
    get "/oauth/authorize", params: {
      response_type: "code",
      client_id: @cimd_client_id,
      redirect_uri: @callback_uri,
      scope: "documents:read documents:write",
      state: "xyz-state-123",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "https://www.example.com/mcp"
    }
    assert_response :success
    assert_includes response.body, "Reference MCP Host"
    assert_includes response.body, "permanently delete"

    # 2. User approves consent
    post "/oauth/authorize", params: {
      client_id: @cimd_client_id,
      redirect_uri: @callback_uri,
      state: "xyz-state-123",
      response_type: "code",
      scope: "documents:read documents:write",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "https://www.example.com/mcp"
    }
    assert_response :redirect
    redirect_url = URI.parse(response.headers["Location"])
    redirect_params = URI.decode_www_form(redirect_url.query).to_h
    assert_equal "xyz-state-123", redirect_params["state"]
    assert_equal "https://www.example.com", redirect_params["iss"]
    auth_code = redirect_params.fetch("code")

    # 3. Wrong PKCE code_verifier is rejected (test on separate grant first or verify mismatch fails without issuing token)
    post "/oauth/token", params: {
      grant_type: "authorization_code",
      code: auth_code,
      client_id: @cimd_client_id,
      redirect_uri: @callback_uri,
      code_verifier: "wrong-verifier-value-that-does-not-match-s256-challenge",
      resource: "https://www.example.com/mcp"
    }
    assert_response :bad_request
    assert_equal "invalid_grant", JSON.parse(response.body)["error"]

    # Mint fresh code after failed exchange (Doorkeeper revokes or rejects invalid code)
    verifier2, challenge2 = generate_pkce_pair
    post "/oauth/authorize", params: {
      client_id: @cimd_client_id,
      redirect_uri: @callback_uri,
      state: "xyz-state-456",
      response_type: "code",
      scope: "documents:read documents:write",
      code_challenge: challenge2,
      code_challenge_method: "S256",
      resource: "https://www.example.com/mcp"
    }
    fresh_code = URI.decode_www_form(URI.parse(response.headers["Location"]).query).to_h.fetch("code")

    # 4. Valid PKCE token exchange succeeds
    post "/oauth/token", params: {
      grant_type: "authorization_code",
      code: fresh_code,
      client_id: @cimd_client_id,
      redirect_uri: @callback_uri,
      code_verifier: verifier2,
      resource: "https://www.example.com/mcp"
    }
    assert_response :success
    token_payload = JSON.parse(response.body)
    access_token = token_payload.fetch("access_token")
    refresh_token = token_payload.fetch("refresh_token")
    assert_equal "Bearer", token_payload["token_type"]

    # Raw token is SHA-256 hashed in DB, not stored in plaintext
    refute Doorkeeper::AccessToken.exists?(token: access_token)
    assert_not_nil Doorkeeper::AccessToken.by_token(access_token)

    # Replay of single-use authorization code is rejected
    post "/oauth/token", params: {
      grant_type: "authorization_code",
      code: fresh_code,
      client_id: @cimd_client_id,
      redirect_uri: @callback_uri,
      code_verifier: verifier2,
      resource: "https://www.example.com/mcp"
    }
    assert_response :bad_request
    assert_equal "invalid_grant", JSON.parse(response.body)["error"]

    # 5. Access token authenticates /mcp JSON-RPC tools/list
    post "/mcp",
      params: JSON.generate(jsonrpc: "2.0", id: 1, method: "tools/list"),
      headers: {
        "CONTENT_TYPE" => "application/json",
        "ACCEPT" => "application/json, text/event-stream",
        "AUTHORIZATION" => "Bearer #{access_token}"
      }
    assert_response :success
    rpc_res = JSON.parse(response.body)
    tool_names = rpc_res.dig("result", "tools").map { |t| t["name"] }
    assert_equal %w[
      create_document
      delete_document
      get_document
      list_documents
      open_document
      rename_document
      update_document
    ], tool_names.sort

    # 6. Refresh token rotates refresh token and preserves resource binding
    post "/oauth/token", params: {
      grant_type: "refresh_token",
      refresh_token: refresh_token,
      client_id: @cimd_client_id,
      resource: "https://www.example.com/mcp"
    }
    assert_response :success
    refreshed = JSON.parse(response.body)
    rotated_access_token = refreshed.fetch("access_token")
    rotated_refresh_token = refreshed.fetch("refresh_token")
    assert_not_equal access_token, rotated_access_token
    assert_not_equal refresh_token, rotated_refresh_token

    # Old refresh token cannot be replayed after rotation
    post "/oauth/token", params: {
      grant_type: "refresh_token",
      refresh_token: refresh_token,
      client_id: @cimd_client_id,
      resource: "https://www.example.com/mcp"
    }
    assert_response :bad_request

    # Rotated access token works on /mcp
    post "/mcp",
      params: JSON.generate(jsonrpc: "2.0", id: 2, method: "tools/list"),
      headers: {
        "CONTENT_TYPE" => "application/json",
        "ACCEPT" => "application/json, text/event-stream",
        "AUTHORIZATION" => "Bearer #{rotated_access_token}"
      }
    assert_response :success

    # 7. Token revocation immediately invalidates /mcp access
    post "/oauth/revoke", params: {
      token: rotated_access_token,
      client_id: @cimd_client_id
    }
    assert_response :success

    post "/mcp",
      params: JSON.generate(jsonrpc: "2.0", id: 3, method: "tools/list"),
      headers: {
        "CONTENT_TYPE" => "application/json",
        "ACCEPT" => "application/json, text/event-stream",
        "AUTHORIZATION" => "Bearer #{rotated_access_token}"
      }
    assert_response :unauthorized
  end

  test "enforces PKCE S256, redirect_uri exact match, RFC 8707 resource binding, and scope non-escalation" do
    app = Doorkeeper::Application.create!(
      name: "Pre-Registered CLI",
      uid: "preregistered-cli",
      redirect_uri: "http://127.0.0.1:44444/callback",
      scopes: "documents:read documents:write",
      confidential: false,
      registration_source: "manual"
    )

    post session_path, params: { email_address: @verified_user.email_address, password: "secure-password-123" }
    assert_redirected_to root_path

    verifier, challenge = generate_pkce_pair

    # Missing PKCE rejected
    get "/oauth/authorize", params: {
      response_type: "code",
      client_id: app.uid,
      redirect_uri: "http://127.0.0.1:44444/callback",
      scope: "documents:read"
    }
    assert_response :bad_request
    assert_equal "invalid_request", JSON.parse(response.body)["error"]

    # PKCE plain rejected
    get "/oauth/authorize", params: {
      response_type: "code",
      client_id: app.uid,
      redirect_uri: "http://127.0.0.1:44444/callback",
      scope: "documents:read",
      code_challenge: verifier,
      code_challenge_method: "plain"
    }
    assert_response :bad_request

    # Wrong RFC 8707 resource rejected at /oauth/authorize
    get "/oauth/authorize", params: {
      response_type: "code",
      client_id: app.uid,
      redirect_uri: "http://127.0.0.1:44444/callback",
      scope: "documents:read",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "https://other-service.example.test/mcp"
    }
    assert_response :bad_request
    assert_equal "invalid_target", JSON.parse(response.body)["error"]

    # Unregistered redirect_uri does NOT redirect to attacker
    get "/oauth/authorize", params: {
      response_type: "code",
      client_id: app.uid,
      redirect_uri: "https://evil.example.test/steal",
      scope: "documents:read",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "https://www.example.com/mcp"
    }
    refute_equal 302, response.status
    refute_includes response.headers["Location"].to_s, "evil.example.test"

    # Mint read-only token and verify refresh cannot escalate to documents:write
    post "/oauth/authorize", params: {
      client_id: app.uid,
      redirect_uri: "http://127.0.0.1:44444/callback",
      response_type: "code",
      scope: "documents:read",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "https://www.example.com/mcp"
    }
    read_code = URI.decode_www_form(URI.parse(response.headers["Location"]).query).to_h.fetch("code")

    # Wrong resource on token exchange rejected
    post "/oauth/token", params: {
      grant_type: "authorization_code",
      code: read_code,
      client_id: app.uid,
      redirect_uri: "http://127.0.0.1:44444/callback",
      code_verifier: verifier,
      resource: "https://other-service.example.test/mcp"
    }
    assert_response :bad_request
    assert_equal "invalid_target", JSON.parse(response.body)["error"]

    # Valid exchange for read-only token
    post "/oauth/token", params: {
      grant_type: "authorization_code",
      code: read_code,
      client_id: app.uid,
      redirect_uri: "http://127.0.0.1:44444/callback",
      code_verifier: verifier,
      resource: "https://www.example.com/mcp"
    }
    assert_response :success
    read_tokens = JSON.parse(response.body)

    # Attempt scope escalation on refresh
    post "/oauth/token", params: {
      grant_type: "refresh_token",
      refresh_token: read_tokens.fetch("refresh_token"),
      client_id: app.uid,
      scope: "documents:read documents:write",
      resource: "https://www.example.com/mcp"
    }
    assert_response :bad_request

    # Token bound to a different resource is rejected by /mcp TokenVerifier
    wrong_aud_token = Doorkeeper::AccessToken.create!(
      application: app,
      resource_owner_id: @verified_user.id,
      scopes: "documents:read",
      expires_in: 3600,
      resource: "https://different-resource.example.test/mcp"
    )
    post "/mcp",
      params: JSON.generate(jsonrpc: "2.0", id: 9, method: "tools/list"),
      headers: {
        "CONTENT_TYPE" => "application/json",
        "ACCEPT" => "application/json, text/event-stream",
        "AUTHORIZATION" => "Bearer #{wrong_aud_token.plaintext_token}"
      }
    assert_response :unauthorized
  end

  test "legacy Dynamic Client Registration (DCR) respects ALLOW_LEGACY_DCR configuration" do
    orig = ENV["ALLOW_LEGACY_DCR"]

    ENV["ALLOW_LEGACY_DCR"] = "false"
    post "/oauth/register",
      params: JSON.generate(client_name: "Legacy Host", redirect_uris: ["http://127.0.0.1:7777/cb"]),
      headers: { "CONTENT_TYPE" => "application/json" }
    assert_response :not_found
    assert_equal "registration_not_supported", JSON.parse(response.body)["error"]

    ENV["ALLOW_LEGACY_DCR"] = "true"
    post "/oauth/register",
      params: JSON.generate(client_name: "Legacy Host", redirect_uris: ["http://127.0.0.1:7777/cb"]),
      headers: { "CONTENT_TYPE" => "application/json" }
    assert_response :created
    reg = JSON.parse(response.body)
    assert_equal "Legacy Host", reg["client_name"]
    assert_equal "none", reg["token_endpoint_auth_method"]
    assert reg["client_id"].present?

    get "/.well-known/oauth-authorization-server"
    asm = JSON.parse(response.body)
    assert_equal "https://www.example.com/oauth/register", asm["registration_endpoint"]
  ensure
    ENV["ALLOW_LEGACY_DCR"] = orig
  end

  private

  def generate_pkce_pair
    verifier = SecureRandom.urlsafe_base64(48)
    challenge = Base64.urlsafe_encode64(Digest::SHA256.digest(verifier), padding: false)
    [verifier, challenge]
  end
end
