# frozen_string_literal: true

require "test_helper"
require "stringio"

class SecurityHardeningTest < ActionDispatch::IntegrationTest
  setup do
    https! true
    Rack::Attack.cache.store.clear
  end

  teardown do
    Rack::Attack.cache.store.clear
  end

  test "healthcheck endpoint verifies PostgreSQL connectivity" do
    get "/healthz"
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal "ok", body["status"]
    assert_equal "ok", body["database"]
  end

  test "browser responses emit strict Content-Security-Policy and defensive headers" do
    get root_path
    assert_response :success

    assert_equal "DENY", response.headers["X-Frame-Options"]
    assert_equal "nosniff", response.headers["X-Content-Type-Options"]
    assert_equal "strict-origin-when-cross-origin", response.headers["Referrer-Policy"]
    assert_includes response.headers["Permissions-Policy"].to_s, "camera=()"

    csp = response.headers["Content-Security-Policy"].to_s
    assert_includes csp, "default-src 'self'"
    assert_includes csp, "object-src 'none'"
    assert_includes csp, "base-uri 'none'"
    assert_includes csp, "frame-ancestors 'none'"
    assert_match(/script-src 'self' 'nonce-[A-Za-z0-9+\/=]+'/, csp)
  end

  test "CORS on /mcp is denied by default and strictly scoped when MCP_ALLOWED_CORS_ORIGINS is set" do
    orig = ENV["MCP_ALLOWED_CORS_ORIGINS"]
    ENV.delete("MCP_ALLOWED_CORS_ORIGINS")

    process :options, "/mcp", headers: {
      "HTTP_ORIGIN" => "https://untrusted-web.example.test",
      "HTTP_ACCESS_CONTROL_REQUEST_METHOD" => "POST"
    }
    assert_response :forbidden
    assert_nil response.headers["Access-Control-Allow-Origin"]

    # Cross-origin POST with Origin header is denied when no origins are allowlisted
    post "/mcp",
      params: JSON.generate(jsonrpc: "2.0", id: 1, method: "ping"),
      headers: {
        "CONTENT_TYPE" => "application/json",
        "ACCEPT" => "application/json",
        "HTTP_ORIGIN" => "https://untrusted-web.example.test"
      }
    assert_includes [401, 403], response.status
    assert_nil response.headers["Access-Control-Allow-Origin"]

    # Explicit allowlist grants CORS only to the exact configured origin
    ENV["MCP_ALLOWED_CORS_ORIGINS"] = "https://trusted-host.example.test"

    process :options, "/mcp", headers: {
      "HTTP_ORIGIN" => "https://trusted-host.example.test",
      "HTTP_ACCESS_CONTROL_REQUEST_METHOD" => "POST"
    }
    assert_response :no_content
    assert_equal "https://trusted-host.example.test", response.headers["Access-Control-Allow-Origin"]

    process :options, "/mcp", headers: {
      "HTTP_ORIGIN" => "https://untrusted-web.example.test",
      "HTTP_ACCESS_CONTROL_REQUEST_METHOD" => "POST"
    }
    assert_response :forbidden
    assert_nil response.headers["Access-Control-Allow-Origin"]
  ensure
    ENV["MCP_ALLOWED_CORS_ORIGINS"] = orig
  end

  test "oversized /mcp request bodies are rejected with 413 Payload Too Large" do
    orig = ENV["MAX_MCP_REQUEST_BYTES"]
    ENV["MAX_MCP_REQUEST_BYTES"] = "1024"

    user = User.create!(
      email_address: "limits@example.test",
      password: "secure-password-123",
      email_verified_at: Time.current
    )
    app = Doorkeeper::Application.create!(
      name: "Limits Client",
      uid: "limits-client",
      redirect_uri: "http://127.0.0.1:12345/cb",
      scopes: "documents:read documents:write",
      confidential: false
    )
    tok = Doorkeeper::AccessToken.create!(
      application: app,
      resource_owner_id: user.id,
      scopes: "documents:read documents:write",
      expires_in: 3600,
      resource: "https://www.example.com/mcp"
    )

    huge_body = JSON.generate(
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_document",
        arguments: { title: "Huge", markdown: "x" * 2048 }
      }
    )

    post "/mcp",
      params: huge_body,
      headers: {
        "CONTENT_TYPE" => "application/json",
        "ACCEPT" => "application/json",
        "AUTHORIZATION" => "Bearer #{tok.plaintext_token}"
      }

    assert_equal 413, response.status
  ensure
    ENV["MAX_MCP_REQUEST_BYTES"] = orig
  end

  test "Rack::Attack throttles brute-force login and DCR bursts with 429 and Retry-After" do
    orig = ENV["ENABLE_RACK_ATTACK_IN_TEST"]
    ENV["ENABLE_RACK_ATTACK_IN_TEST"] = "true"

    15.times do
      post session_path, params: { email_address: "brute@example.test", password: "wrong" }
      assert_equal 422, response.status
    end

    post session_path, params: { email_address: "brute@example.test", password: "wrong" }
    assert_equal 429, response.status
    assert response.headers["Retry-After"].present?
    assert_equal "rate_limited", JSON.parse(response.body)["error"]
  ensure
    ENV["ENABLE_RACK_ATTACK_IN_TEST"] = orig
  end

  test "parameter filter redacts passwords, tokens, OAuth codes, and private Markdown bodies from logs" do
    filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
    filtered = filter.filter(
      "password" => "SUPER_SECRET_PASSWORD_SENTINEL",
      "email_address" => "private-person@example.test",
      "access_token" => "ACCESS_TOKEN_SENTINEL",
      "refresh_token" => "REFRESH_TOKEN_SENTINEL",
      "code" => "OAUTH_AUTH_CODE_SENTINEL",
      "code_verifier" => "PKCE_VERIFIER_SENTINEL",
      "authorization" => "Bearer BEARER_SENTINEL",
      "markdown" => "# CONFIDENTIAL_MARKDOWN_BODY_SENTINEL"
    )

    serialized = JSON.generate(filtered)
    refute_includes serialized, "SUPER_SECRET_PASSWORD_SENTINEL"
    refute_includes serialized, "private-person@example.test"
    refute_includes serialized, "ACCESS_TOKEN_SENTINEL"
    refute_includes serialized, "REFRESH_TOKEN_SENTINEL"
    refute_includes serialized, "OAUTH_AUTH_CODE_SENTINEL"
    refute_includes serialized, "PKCE_VERIFIER_SENTINEL"
    refute_includes serialized, "BEARER_SENTINEL"
    refute_includes serialized, "CONFIDENTIAL_MARKDOWN_BODY_SENTINEL"
  end
end
