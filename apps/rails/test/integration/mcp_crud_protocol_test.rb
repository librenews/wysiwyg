# frozen_string_literal: true

require "test_helper"
require "faraday"
require "mcp"
require "puma"
require "socket"
require "uri"

class McpCrudProtocolTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  CIMD_URL = "https://mcp-client.example.test/oauth/client.json"
  CALLBACK_URI = "http://127.0.0.1:43999/oauth/callback"

  setup do
    clean_tables!

    sock = TCPServer.new("127.0.0.1", 0)
    @port = sock.addr[1]
    sock.close

    @base_url = "http://127.0.0.1:#{@port}"
    @mcp_url = "#{@base_url}/mcp"

    @alice = User.create!(
      email_address: "alice-mcp@example.test",
      password: "correct-horse-battery-staple",
      email_verified_at: Time.current
    )
    @bob = User.create!(
      email_address: "bob-mcp@example.test",
      password: "correct-horse-battery-staple",
      email_verified_at: Time.current
    )

    Oauth::CimdResolver.test_dns_resolver = ->(_host) { ["93.184.216.34"] }
    Oauth::CimdResolver.test_fetcher = ->(url) {
      JSON.generate(
        client_id: url,
        client_name: "Official Ruby MCP SDK Client",
        token_endpoint_auth_method: "none",
        redirect_uris: [CALLBACK_URI]
      )
    }

    @puma = Puma::Server.new(Rails.application, nil, min_threads: 1, max_threads: 4)
    @puma.add_tcp_listener("127.0.0.1", @port)
    @puma.run
  end

  teardown do
    @puma&.stop(true)
    Oauth::CimdResolver.test_fetcher = nil
    Oauth::CimdResolver.test_dns_resolver = nil
    clean_tables!
  end

  test "MCP::Client::OAuth::Provider + modern 2026-07-28 and legacy 2025-11-25 headless CRUD lifecycle" do
    alice_client = connect_authenticated_mcp_client(
      user: @alice,
      scopes: "documents:read documents:write",
      mode: :modern
    )
    assert_equal "2026-07-28", alice_client.protocol_version
    assert_includes alice_client.server_capabilities.dig("extensions").keys, MCP::Apps::EXTENSION_ID

    # Verify all 7 tools and open_document UI metadata
    tools = alice_client.tools
    assert_equal 7, tools.size
    open_tool = tools.find { |t| (t.respond_to?(:name) ? t.name : t["name"]) == "open_document" }
    open_meta = open_tool.respond_to?(:meta) ? open_tool.meta : open_tool["_meta"]
    assert_equal WysiwygConfig::UI_RESOURCE_URI, open_meta.dig("ui", "resourceUri") || open_meta.dig(:ui, :resourceUri)

    # Verify UI resource discovery & read with zero user data interpolation
    resources = alice_client.resources
    assert_equal 1, resources.size
    assert_equal WysiwygConfig::UI_RESOURCE_URI, resources.first["uri"]
    assert_equal WysiwygConfig::UI_RESOURCE_MIME_TYPE, resources.first["mimeType"]

    ui_contents = alice_client.read_resource(uri: WysiwygConfig::UI_RESOURCE_URI)
    ui_html = ui_contents.dig(0, "text")
    assert_includes ui_html, "<!DOCTYPE html>"
    assert_includes ui_html, "mcp-editor-root"
    refute_includes ui_html, @alice.email_address
    refute_includes ui_html, @alice.id

    # 1. create_document
    create_res = alice_client.call_tool(
      name: "create_document",
      arguments: {
        title: "Q4 Architecture Review",
        markdown: "# Overview\n\n- Stateless Streamable HTTP\n- Optimistic concurrency\n"
      }
    )
    refute create_res.dig("result", "isError")
    assert_includes create_res.dig("result", "content", 0, "text"), "Created document"
    doc = create_res.dig("result", "structuredContent", "document")
    doc_id = doc.fetch("id")
    assert_equal "Q4 Architecture Review", doc["title"]
    assert_equal 1, doc["revision"]

    # 2. list_documents (omits markdown body)
    list_res = alice_client.call_tool(name: "list_documents", arguments: { limit: 10 })
    summaries = list_res.dig("result", "structuredContent", "documents")
    assert_equal 1, summaries.size
    assert_equal doc_id, summaries.first["id"]
    refute summaries.first.key?("markdown")

    # 3. get_document & open_document (headless text fallback + structuredContent)
    get_res = alice_client.call_tool(name: "get_document", arguments: { id: doc_id })
    assert_equal doc, get_res.dig("result", "structuredContent", "document")
    assert_includes get_res.dig("result", "content", 0, "text"), "# Overview"

    open_res = alice_client.call_tool(name: "open_document", arguments: { id: doc_id })
    assert_equal doc, open_res.dig("result", "structuredContent", "document")
    assert_includes open_res.dig("result", "content", 0, "text"), "Opened \"Q4 Architecture Review\""

    # 4. Legacy 2025-11-25 handshake client operates concurrently on the same document
    legacy_client = connect_authenticated_mcp_client(
      user: @alice,
      scopes: "documents:read documents:write",
      protocol_version: "2025-11-25"
    )
    assert_equal "2025-11-25", legacy_client.protocol_version

    upd_res = legacy_client.call_tool(
      name: "update_document",
      arguments: {
        id: doc_id,
        markdown: "# Overview\n\n- Updated from 2025-11-25 client\n",
        expected_revision: 1
      }
    )
    refute upd_res.dig("result", "isError")
    assert_equal 2, upd_res.dig("result", "structuredContent", "document", "revision")

    # 5. Stale write from first session fails deterministically with conflict + current_revision
    conflict_res = alice_client.call_tool(
      name: "update_document",
      arguments: {
        id: doc_id,
        markdown: "# Overview\n\n- Stale edit\n",
        expected_revision: 1
      }
    )
    assert_equal true, conflict_res.dig("result", "isError")
    assert_equal(
      { "code" => "conflict", "message" => "Document has changed since revision 1", "current_revision" => 2 },
      conflict_res.dig("result", "structuredContent", "error")
    )

    # 6. rename_document
    rename_res = alice_client.call_tool(
      name: "rename_document",
      arguments: {
        id: doc_id,
        title: "Q4 Architecture Review (Final)",
        expected_revision: 2
      }
    )
    assert_equal 3, rename_res.dig("result", "structuredContent", "document", "revision")
    assert_equal "Q4 Architecture Review (Final)", rename_res.dig("result", "structuredContent", "document", "title")

    # 7. delete_document
    del_res = alice_client.call_tool(
      name: "delete_document",
      arguments: { id: doc_id, expected_revision: 3, confirm: true }
    )
    assert_equal({ "id" => doc_id, "deleted" => true }, del_res.dig("result", "structuredContent"))

    after_del = alice_client.call_tool(name: "get_document", arguments: { id: doc_id })
    assert_equal true, after_del.dig("result", "isError")
    assert_equal "not_found", after_del.dig("result", "structuredContent", "error", "code")
  end

  test "enforces documents:read vs documents:write scopes, cross-user isolation, schema validation, and missing UI bundle error" do
    alice_writer = connect_authenticated_mcp_client(
      user: @alice,
      scopes: "documents:read documents:write",
      mode: :modern
    )
    created = alice_writer.call_tool(
      name: "create_document",
      arguments: { title: "Alice Secret Roadmap", markdown: "Top secret" }
    ).dig("result", "structuredContent", "document")

    # Read-only token for Alice can read and open UI, but cannot mutate
    alice_reader = connect_authenticated_mcp_client(
      user: @alice,
      scopes: "documents:read",
      mode: :modern
    )
    assert_equal 1, alice_reader.call_tool(name: "list_documents", arguments: {}).dig("result", "structuredContent", "documents").size
    assert_equal "Top secret", alice_reader.call_tool(name: "get_document", arguments: { id: created["id"] }).dig("result", "structuredContent", "document", "markdown")
    assert_includes alice_reader.read_resource(uri: WysiwygConfig::UI_RESOURCE_URI).dig(0, "text"), "<!DOCTYPE html>"

    [
      ["create_document", { title: "Unauthorized Create" }],
      ["update_document", { id: created["id"], markdown: "Tamper", expected_revision: 1 }],
      ["rename_document", { id: created["id"], title: "Tamper", expected_revision: 1 }],
      ["delete_document", { id: created["id"], expected_revision: 1, confirm: true }]
    ].each do |tool_name, args|
      res = alice_reader.call_tool(name: tool_name, arguments: args)
      assert_equal true, res.dig("result", "isError"), "Expected #{tool_name} to fail for read-only token"
      assert_equal "forbidden", res.dig("result", "structuredContent", "error", "code")
    end

    # Cross-account isolation: Bob's full write token receives indistinguishable not_found
    bob_client = connect_authenticated_mcp_client(
      user: @bob,
      scopes: "documents:read documents:write",
      mode: :modern
    )
    assert_empty bob_client.call_tool(name: "list_documents", arguments: {}).dig("result", "structuredContent", "documents")

    [
      ["get_document", { id: created["id"] }],
      ["open_document", { id: created["id"] }],
      ["update_document", { id: created["id"], markdown: "Bob overwrite", expected_revision: 1 }],
      ["rename_document", { id: created["id"], title: "Bob rename", expected_revision: 1 }],
      ["delete_document", { id: created["id"], expected_revision: 1, confirm: true }]
    ].each do |tool_name, args|
      res = bob_client.call_tool(name: tool_name, arguments: args)
      assert_equal true, res.dig("result", "isError")
      err = res.dig("result", "structuredContent", "error")
      assert_equal "not_found", err["code"]
      refute err.key?("current_revision")
    end

    # Unexpected extra arguments rejected by inputSchema validation
    raw_invalid = Faraday.post(@mcp_url) do |req|
      token = issue_direct_token(user: @alice, scopes: "documents:read documents:write")
      req.headers["Authorization"] = "Bearer #{token}"
      req.headers["Content-Type"] = "application/json"
      req.headers["Accept"] = "application/json"
      req.body = JSON.generate(
        jsonrpc: "2.0",
        id: 77,
        method: "tools/call",
        params: {
          name: "create_document",
          arguments: { title: "Valid", unexpected_extra_field: true }
        }
      )
    end
    assert_equal 200, raw_invalid.status
    parsed_invalid = JSON.parse(raw_invalid.body)
    assert(parsed_invalid.key?("error") || parsed_invalid.dig("result", "isError") == true)

    # Missing UI bundle fails cleanly with a JSON-RPC error instead of crashing Puma
    orig_bundle = ENV["MCP_EDITOR_BUNDLE_PATH"]
    ENV["MCP_EDITOR_BUNDLE_PATH"] = "/nonexistent/path/editor-v1.html"
    missing_bundle_resp = Faraday.post(@mcp_url) do |req|
      token = issue_direct_token(user: @alice, scopes: "documents:read")
      req.headers["Authorization"] = "Bearer #{token}"
      req.headers["Content-Type"] = "application/json"
      req.headers["Accept"] = "application/json"
      req.body = JSON.generate(
        jsonrpc: "2.0",
        id: 88,
        method: "resources/read",
        params: { uri: WysiwygConfig::UI_RESOURCE_URI }
      )
    end
    assert_equal 200, missing_bundle_resp.status
    assert JSON.parse(missing_bundle_resp.body).key?("error")
  ensure
    ENV["MCP_EDITOR_BUNDLE_PATH"] = orig_bundle
  end

  private

  def clean_tables!
    Document.delete_all
    Doorkeeper::AccessToken.delete_all
    Doorkeeper::AccessGrant.delete_all
    Doorkeeper::Application.delete_all
    AccountToken.delete_all
    Session.delete_all
    User.delete_all
  end

  def issue_direct_token(user:, scopes:)
    app = Doorkeeper::Application.find_or_create_by!(uid: "direct-test-client") do |a|
      a.name = "Direct Test Client"
      a.redirect_uri = CALLBACK_URI
      a.scopes = "documents:read documents:write"
      a.confidential = false
    end
    tok = Doorkeeper::AccessToken.create!(
      application: app,
      resource_owner_id: user.id,
      scopes: scopes,
      expires_in: 3600,
      resource: @mcp_url
    )
    tok.plaintext_token
  end

  def connect_authenticated_mcp_client(user:, scopes:, mode: nil, protocol_version: nil)
    captured_auth_url = nil
    provider = MCP::Client::OAuth::Provider.new(
      client_metadata: {
        redirect_uris: [CALLBACK_URI],
        grant_types: %w[authorization_code refresh_token],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        client_name: "Official Ruby MCP SDK Client",
        scope: scopes
      },
      redirect_uri: CALLBACK_URI,
      client_id_metadata_document_url: CIMD_URL,
      storage: MCP::Client::OAuth::InMemoryStorage.new,
      redirect_handler: ->(url) { captured_auth_url = url },
      callback_handler: -> { approve_oauth_in_browser_session(user: user, auth_url: captured_auth_url, scopes: scopes) }
    )

    transport = MCP::Client::HTTP.new(url: @mcp_url, oauth: provider)
    client = MCP::Client.new(transport: transport)

    if mode == :modern
      client.connect(
        client_info: { name: "ruby_mcp_modern_test", version: "0.1.0" },
        capabilities: { extensions: MCP::Apps.capability },
        mode: :modern
      )
    else
      client.connect(
        client_info: { name: "ruby_mcp_legacy_test", version: "0.1.0" },
        capabilities: { extensions: MCP::Apps.capability },
        protocol_version: protocol_version
      )
    end
    client
  end

  def approve_oauth_in_browser_session(user:, auth_url:, scopes:)
    cookies = {}
    merge_cookies = lambda do |resp|
      Array(resp.headers["set-cookie"]).flat_map { |h| h.split(/,(?=[^;]+=)/) }.each do |raw|
        pair = raw.split(";").first.to_s.strip
        k, v = pair.split("=", 2)
        cookies[k] = v if k && v
      end
    end
    cookie_header = -> { cookies.map { |k, v| "#{k}=#{v}" }.join("; ") }

    # Sign in to obtain signed session cookie
    login_page = Faraday.get("#{@base_url}/session/new")
    merge_cookies.call(login_page)

    login_resp = Faraday.post("#{@base_url}/session") do |req|
      req.headers["Cookie"] = cookie_header.call
      req.headers["Content-Type"] = "application/x-www-form-urlencoded"
      req.body = URI.encode_www_form(
        email_address: user.email_address,
        password: "correct-horse-battery-staple"
      )
    end
    merge_cookies.call(login_resp)

    # Adjust requested scope on auth_url if testing narrower scope (e.g. documents:read only)
    parsed_auth = URI.parse(auth_url.to_s)
    auth_params = URI.decode_www_form(parsed_auth.query.to_s).to_h
    auth_params["scope"] = scopes
    parsed_auth.query = URI.encode_www_form(auth_params)

    consent_resp = Faraday.get(parsed_auth.to_s) do |req|
      req.headers["Cookie"] = cookie_header.call
    end
    assert_equal 200, consent_resp.status, "Expected 200 consent page, got #{consent_resp.status}: #{consent_resp.body}"
    merge_cookies.call(consent_resp)

    approve_resp = Faraday.post("#{@base_url}/oauth/authorize") do |req|
      req.headers["Cookie"] = cookie_header.call
      req.headers["Content-Type"] = "application/x-www-form-urlencoded"
      req.body = URI.encode_www_form(
        client_id: auth_params["client_id"],
        redirect_uri: auth_params["redirect_uri"],
        state: auth_params["state"],
        response_type: auth_params["response_type"],
        scope: auth_params["scope"],
        code_challenge: auth_params["code_challenge"],
        code_challenge_method: auth_params["code_challenge_method"],
        resource: auth_params["resource"]
      )
    end
    assert_equal 302, approve_resp.status, "Expected 302 approval redirect, got #{approve_resp.status}: #{approve_resp.body}"

    redirect_loc = URI.parse(approve_resp.headers["location"])
    redirect_params = URI.decode_www_form(redirect_loc.query.to_s).to_h
    assert_equal @base_url, redirect_params["iss"]
    [redirect_params["code"], redirect_params["state"]]
  end
end
