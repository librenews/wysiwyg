# frozen_string_literal: true

require "faraday"
require "json"
require "minitest/autorun"
require "socket"
require "uri"
require_relative "spike_server"

class Phase0ProtocolAndOAuthSpikeTest < Minitest::Test
  CIMD_URL = "https://spike-host.example.test/oauth/client.json"
  REDIRECT_URI = "http://127.0.0.1:43111/callback"

  def setup
    sock = TCPServer.new("127.0.0.1", 0)
    @port = sock.addr[1]
    sock.close

    @ctx = Phase0Spike.build_app(
      port: @port,
      cimd_allowlist: {
        CIMD_URL => {
          "client_id" => CIMD_URL,
          "client_name" => "Spike CIMD Client",
          "redirect_uris" => [REDIRECT_URI]
        }
      }
    )
    @puma = Puma::Server.new(@ctx[:app], nil, min_threads: 1, max_threads: 4)
    @puma.add_tcp_listener("127.0.0.1", @port)
    @puma.run
  end

  def teardown
    @puma&.stop(true)
  end

  def complete_simulated_redirect(auth_url)
    res = Faraday.get(auth_url.to_s)
    assert_equal 302, res.status, "Expected 302 from /oauth/authorize, got #{res.status}: #{res.body}"
    location = URI.parse(res.headers["location"])
    params = URI.decode_www_form(location.query.to_s).to_h
    [params["code"], params["state"], params["iss"]]
  end

  def build_oauth_provider(cimd_url: nil, preregistered_client_id: nil)
    storage = MCP::Client::OAuth::InMemoryStorage.new
    if preregistered_client_id
      storage.save_client_information({
        "client_id" => preregistered_client_id,
        "token_endpoint_auth_method" => "none",
        "issuer" => @ctx[:base_url]
      })
    end

    captured_url = nil
    MCP::Client::OAuth::Provider.new(
      client_metadata: {
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        client_name: "Phase 0 Test Client"
      },
      redirect_uri: REDIRECT_URI,
      client_id_metadata_document_url: cimd_url,
      storage: storage,
      redirect_handler: ->(url) { captured_url = url },
      callback_handler: -> { complete_simulated_redirect(captured_url) }
    )
  end

  def test_unauthenticated_401_challenge_and_discovery_documents
    res = Faraday.post("#{@ctx[:base_url]}/mcp") do |req|
      req.headers["Content-Type"] = "application/json"
      req.headers["Accept"] = "application/json"
      req.body = '{"jsonrpc":"2.0","id":1,"method":"ping"}'
    end
    assert_equal 401, res.status
    challenge = MCP::Client::OAuth::Discovery.parse_www_authenticate(res.headers["www-authenticate"])
    assert_equal "#{@ctx[:base_url]}/.well-known/oauth-protected-resource/mcp", challenge["resource_metadata"]
    assert_equal "documents:read documents:write", challenge["scope"]

    prm = JSON.parse(Faraday.get(challenge["resource_metadata"]).body)
    assert_equal @ctx[:canonical_resource], prm["resource"]
    assert_equal [@ctx[:base_url]], prm["authorization_servers"]

    as_meta = JSON.parse(Faraday.get("#{@ctx[:base_url]}/.well-known/oauth-authorization-server").body)
    assert_equal @ctx[:base_url], as_meta["issuer"]
    assert_includes as_meta["code_challenge_methods_supported"], "S256"
    assert_equal true, as_meta["client_id_metadata_document_supported"]
  end

  def test_cimd_oauth_pkce_and_modern_2026_07_28_mcp_apps_flow
    provider = build_oauth_provider(cimd_url: CIMD_URL)
    transport = MCP::Client::HTTP.new(url: @ctx[:canonical_resource], oauth: provider)
    client = MCP::Client.new(transport: transport)

    client.connect(
      client_info: { name: "phase0_modern_client", version: "0.1.0" },
      capabilities: { extensions: MCP::Apps.capability },
      mode: :modern
    )
    assert_equal "2026-07-28", client.protocol_version
    assert_includes client.server_capabilities.dig("extensions").keys, MCP::Apps::EXTENSION_ID

    resources = client.resources
    assert_equal 1, resources.size
    assert_equal Phase0Spike::UI_URI, resources.first["uri"]
    assert_equal MCP::Apps::RESOURCE_MIME_TYPE, resources.first["mimeType"]

    read_res = client.read_resource(uri: Phase0Spike::UI_URI)
    html = read_res.dig(0, "text")
    assert_includes html, "wysiwyg.md Phase 0 Spike"

    open_res = client.call_tool(
      name: "open_synthetic_doc",
      arguments: { id: Phase0Spike::SYNTHETIC_DOC_ID }
    )
    doc = open_res.dig("result", "structuredContent", "document")
    assert_equal 1, doc["revision"]
    assert_equal Phase0Spike::INITIAL_SYNTHETIC_MARKDOWN, doc["markdown"]

    updated_md = doc["markdown"].sub("Title\n=====", "# Title Updated")
    save_res = client.call_tool(
      name: "save_synthetic_doc",
      arguments: {
        id: Phase0Spike::SYNTHETIC_DOC_ID,
        markdown: updated_md,
        expected_revision: 1
      }
    )
    assert_equal 2, save_res.dig("result", "structuredContent", "document", "revision")

    conflict_res = client.call_tool(
      name: "save_synthetic_doc",
      arguments: {
        id: Phase0Spike::SYNTHETIC_DOC_ID,
        markdown: "stale write",
        expected_revision: 1
      }
    )
    assert_equal true, conflict_res.dig("result", "isError")
    assert_equal "conflict", conflict_res.dig("result", "structuredContent", "error", "code")
    assert_equal 2, conflict_res.dig("result", "structuredContent", "error", "current_revision")
  end

  def test_dcr_and_preregistered_and_legacy_2025_11_25_handshake_flow
    # DCR path
    dcr_provider = build_oauth_provider(cimd_url: nil)
    dcr_transport = MCP::Client::HTTP.new(url: @ctx[:canonical_resource], oauth: dcr_provider)
    dcr_client = MCP::Client.new(transport: dcr_transport)
    dcr_client.connect(
      client_info: { name: "phase0_legacy_dcr_client", version: "0.1.0" },
      protocol_version: "2025-11-25",
      capabilities: { extensions: MCP::Apps.capability }
    )
    assert_equal "2025-11-25", dcr_client.protocol_version
    assert_match(/\Adcr-/, dcr_provider.client_information["client_id"])
    assert_equal 2, dcr_client.tools.size

    # Pre-registered path
    pre_provider = build_oauth_provider(preregistered_client_id: "preregistered-spike-client")
    pre_transport = MCP::Client::HTTP.new(url: @ctx[:canonical_resource], oauth: pre_provider)
    pre_client = MCP::Client.new(transport: pre_transport)
    pre_client.connect(mode: :modern)
    assert_equal "2026-07-28", pre_client.protocol_version
  end

  def test_wrong_resource_token_and_revoked_token_and_tampered_pkce_rejected
    # Wrong resource audience rejected with 401
    wrong_token = @ctx[:oauth].issue_test_token!(resource: "https://other.example.test/mcp")
    res = Faraday.post(@ctx[:canonical_resource]) do |req|
      req.headers["Authorization"] = "Bearer #{wrong_token}"
      req.headers["Content-Type"] = "application/json"
      req.headers["Accept"] = "application/json"
      req.body = '{"jsonrpc":"2.0","id":1,"method":"ping"}'
    end
    assert_equal 401, res.status

    # Revoked token rejected with 401
    good_token = @ctx[:oauth].issue_test_token!
    Faraday.post("#{@ctx[:base_url]}/oauth/revoke", URI.encode_www_form(token: good_token))
    rev_res = Faraday.post(@ctx[:canonical_resource]) do |req|
      req.headers["Authorization"] = "Bearer #{good_token}"
      req.headers["Content-Type"] = "application/json"
      req.headers["Accept"] = "application/json"
      req.body = '{"jsonrpc":"2.0","id":1,"method":"ping"}'
    end
    assert_equal 401, rev_res.status

    # Tampered PKCE verifier rejected with 400 invalid_grant
    pkce = MCP::Client::OAuth::PKCE.generate
    auth_res = Faraday.get("#{@ctx[:base_url]}/oauth/authorize", {
      response_type: "code",
      client_id: "preregistered-spike-client",
      redirect_uri: REDIRECT_URI,
      code_challenge: pkce[:code_challenge],
      code_challenge_method: "S256",
      resource: @ctx[:canonical_resource],
      state: "xyz123"
    })
    assert_equal 302, auth_res.status
    code = URI.decode_www_form(URI.parse(auth_res.headers["location"]).query).to_h["code"]
    tok_res = Faraday.post(
      "#{@ctx[:base_url]}/oauth/token",
      URI.encode_www_form(
        grant_type: "authorization_code",
        code: code,
        client_id: "preregistered-spike-client",
        redirect_uri: REDIRECT_URI,
        code_verifier: "wrong-verifier-value-that-does-not-match-challenge",
        resource: @ctx[:canonical_resource]
      )
    )
    assert_equal 400, tok_res.status
    assert_equal "invalid_grant", JSON.parse(tok_res.body)["error"]
  end
end
