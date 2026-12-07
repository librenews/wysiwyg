# frozen_string_literal: true

# Phase 0 Local Loopback Spike Server (SYNTHETIC DATA ONLY — NEVER FOR PRODUCTION)
# Verifies MCP Ruby SDK 1.13.0 stateless Streamable HTTP, MCP Apps UI resource,
# OAuth 2.1 Protected Resource Metadata (RFC 9728), AS Metadata (RFC 8414),
# PKCE S256, CIMD + DCR client registration, and RFC 8707 resource binding.

require "base64"
require "digest"
require "json"
require "mcp"
require "puma"
require "rack"
require "securerandom"
require "time"
require "uri"

module Phase0Spike
  UI_URI = "ui://wysiwyg/spike-editor.html"
  SCOPES = ["documents:read", "documents:write"].freeze
  SYNTHETIC_DOC_ID = "00000000-0000-4000-8000-000000000001"
  INITIAL_SYNTHETIC_MARKDOWN = <<~MD.chomp
    Title
    =====

    Synthetic Phase 0 document with **bold**, *italic*, `code`, and a table:

    | Column | Value |
    | --- | --- |
    | Engine | Milkdown Crepe |
  MD

  class SyntheticStore
    def initialize
      @mutex = Mutex.new
      reset!
    end

    def reset!
      @mutex.synchronize do
        @doc = {
          id: SYNTHETIC_DOC_ID,
          title: "Synthetic Phase 0 Document",
          markdown: INITIAL_SYNTHETIC_MARKDOWN,
          revision: 1,
          updated_at: Time.now.utc.iso8601
        }
      end
    end

    def get(id)
      @mutex.synchronize do
        return nil unless id == @doc[:id]

        @doc.dup
      end
    end

    def save(id:, markdown:, expected_revision:)
      @mutex.synchronize do
        return [:not_found, nil] unless id == @doc[:id]
        if expected_revision != @doc[:revision]
          return [:conflict, @doc[:revision]]
        end

        if markdown != @doc[:markdown]
          @doc = @doc.merge(
            markdown: markdown,
            revision: @doc[:revision] + 1,
            updated_at: Time.now.utc.iso8601
          )
        end
        [:ok, @doc.dup]
      end
    end
  end

  class InMemoryOAuthProvider
    def initialize(base_url:, canonical_resource:, cimd_allowlist: {})
      @base_url = base_url
      @canonical_resource = canonical_resource
      @cimd_allowlist = cimd_allowlist
      @mutex = Mutex.new
      @clients = {
        "preregistered-spike-client" => {
          "client_id" => "preregistered-spike-client",
          "redirect_uris" => ["http://127.0.0.1:43111/callback"],
          "token_endpoint_auth_method" => "none"
        }
      }
      @codes = {}
      @tokens = {}
      @refresh_tokens = {}
    end

    def issue_test_token!(scopes: SCOPES, resource: @canonical_resource, expires_in: 3600, client_id: "preregistered-spike-client", subject: "synthetic-user-1")
      raw = SecureRandom.urlsafe_base64(32)
      @mutex.synchronize do
        @tokens[raw] = {
          client_id: client_id,
          scopes: Array(scopes),
          expires_at: Time.now.to_i + expires_in,
          subject: subject,
          issuer: @base_url,
          resource: resource,
          revoked: false
        }
      end
      raw
    end

    def verify_access_token(raw_token)
      record = @mutex.synchronize { @tokens[raw_token]&.dup }
      raise MCP::Server::OAuth::InvalidTokenError, "Unknown token" unless record
      raise MCP::Server::OAuth::InvalidTokenError, "Revoked token" if record[:revoked]
      if record[:expires_at] <= Time.now.to_i
        raise MCP::Server::OAuth::InvalidTokenError, "Expired token"
      end
      unless record[:resource] == @canonical_resource
        raise MCP::Server::OAuth::InvalidTokenError, "Token audience/resource mismatch"
      end

      MCP::Server::OAuth::AccessToken.new(
        token: raw_token,
        client_id: record[:client_id],
        scopes: record[:scopes],
        expires_at: record[:expires_at],
        subject: record[:subject],
        issuer: record[:issuer],
        audience: record[:resource],
        resource: @canonical_resource
      )
    end

    def metadata_json
      {
        issuer: @base_url,
        authorization_endpoint: "#{@base_url}/oauth/authorize",
        token_endpoint: "#{@base_url}/oauth/token",
        revocation_endpoint: "#{@base_url}/oauth/revoke",
        registration_endpoint: "#{@base_url}/oauth/register",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: SCOPES,
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true
      }.to_json
    end

    def handle_register(req)
      payload = JSON.parse(req.body.read)
      redirect_uris = Array(payload["redirect_uris"])
      if redirect_uris.empty?
        return json_response(400, { error: "invalid_redirect_uri" })
      end

      client_id = "dcr-#{SecureRandom.hex(8)}"
      record = {
        "client_id" => client_id,
        "client_name" => payload["client_name"] || "Spike DCR Client",
        "redirect_uris" => redirect_uris,
        "grant_types" => ["authorization_code", "refresh_token"],
        "response_types" => ["code"],
        "token_endpoint_auth_method" => "none"
      }
      @mutex.synchronize { @clients[client_id] = record }
      json_response(201, record)
    rescue JSON::ParserError
      json_response(400, { error: "invalid_client_metadata" })
    end

    def handle_authorize(req)
      params = req.params
      client = resolve_client(params["client_id"])
      return json_response(400, { error: "invalid_client" }) unless client

      redirect_uri = params["redirect_uri"].to_s
      unless Array(client["redirect_uris"]).include?(redirect_uri)
        return json_response(400, { error: "invalid_redirect_uri" })
      end

      if params["response_type"] != "code"
        return redirect_error(redirect_uri, "unsupported_response_type", params["state"])
      end

      unless params["code_challenge_method"] == "S256" && !params["code_challenge"].to_s.empty?
        return redirect_error(redirect_uri, "invalid_request", params["state"], "PKCE S256 required")
      end

      resource = params["resource"].to_s
      unless resource == @canonical_resource
        return redirect_error(redirect_uri, "invalid_target", params["state"], "Resource mismatch")
      end

      requested_scopes = params["scope"].to_s.split
      requested_scopes = SCOPES if requested_scopes.empty?
      unless (requested_scopes - SCOPES).empty?
        return redirect_error(redirect_uri, "invalid_scope", params["state"])
      end

      code = SecureRandom.urlsafe_base64(24)
      @mutex.synchronize do
        @codes[code] = {
          client_id: client["client_id"],
          redirect_uri: redirect_uri,
          code_challenge: params["code_challenge"],
          resource: resource,
          scopes: requested_scopes,
          subject: "synthetic-user-1",
          expires_at: Time.now.to_i + 300
        }
      end

      uri = URI.parse(redirect_uri)
      existing_q = URI.decode_www_form(uri.query.to_s)
      existing_q << ["code", code]
      existing_q << ["state", params["state"]] if params["state"]
      existing_q << ["iss", @base_url]
      uri.query = URI.encode_www_form(existing_q)
      [302, { "location" => uri.to_s }, []]
    end

    def handle_token(req)
      params = URI.decode_www_form(req.body.read).to_h
      case params["grant_type"]
      when "authorization_code"
        exchange_code(params)
      when "refresh_token"
        exchange_refresh(params)
      else
        json_response(400, { error: "unsupported_grant_type" })
      end
    end

    def handle_revoke(req)
      params = URI.decode_www_form(req.body.read).to_h
      tok = params["token"].to_s
      @mutex.synchronize do
        @tokens[tok][:revoked] = true if @tokens[tok]
        @refresh_tokens.delete(tok)
      end
      [200, { "content-type" => "application/json" }, ["{}"]]
    end

    private

    def resolve_client(client_id)
      return nil if client_id.to_s.empty?

      existing = @mutex.synchronize { @clients[client_id] }
      return existing if existing

      if MCP::Client::OAuth::Discovery.client_id_metadata_document_url?(client_id)
        doc = @cimd_allowlist[client_id]
        return doc if doc && doc["client_id"] == client_id
      end
      nil
    end

    def exchange_code(params)
      grant = @mutex.synchronize { @codes.delete(params["code"].to_s) }
      return json_response(400, { error: "invalid_grant" }) unless grant
      return json_response(400, { error: "invalid_grant" }) if grant[:expires_at] <= Time.now.to_i
      return json_response(400, { error: "invalid_grant" }) unless grant[:client_id] == params["client_id"]
      return json_response(400, { error: "invalid_grant" }) unless grant[:redirect_uri] == params["redirect_uri"]

      if params["resource"] && params["resource"] != grant[:resource]
        return json_response(400, { error: "invalid_target" })
      end

      verifier = params["code_verifier"].to_s
      computed = Base64.urlsafe_encode64(Digest::SHA256.digest(verifier), padding: false)
      unless Rack::Utils.secure_compare(computed, grant[:code_challenge])
        return json_response(400, { error: "invalid_grant", error_description: "PKCE verification failed" })
      end

      mint_token_pair(
        client_id: grant[:client_id],
        scopes: grant[:scopes],
        resource: grant[:resource],
        subject: grant[:subject]
      )
    end

    def exchange_refresh(params)
      rt = @mutex.synchronize { @refresh_tokens.delete(params["refresh_token"].to_s) }
      return json_response(400, { error: "invalid_grant" }) unless rt
      return json_response(400, { error: "invalid_grant" }) unless rt[:client_id] == params["client_id"]

      if params["resource"] && params["resource"] != rt[:resource]
        return json_response(400, { error: "invalid_target" })
      end

      requested_scopes = params["scope"] ? params["scope"].split : rt[:scopes]
      unless (requested_scopes - rt[:scopes]).empty?
        return json_response(400, { error: "invalid_scope" })
      end

      mint_token_pair(
        client_id: rt[:client_id],
        scopes: requested_scopes,
        resource: rt[:resource],
        subject: rt[:subject]
      )
    end

    def mint_token_pair(client_id:, scopes:, resource:, subject:)
      access = issue_test_token!(scopes: scopes, resource: resource, client_id: client_id, subject: subject)
      refresh = SecureRandom.urlsafe_base64(32)
      @mutex.synchronize do
        @refresh_tokens[refresh] = {
          client_id: client_id,
          scopes: scopes,
          resource: resource,
          subject: subject
        }
      end
      json_response(200, {
        access_token: access,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: refresh,
        scope: scopes.join(" ")
      })
    end

    def redirect_error(redirect_uri, error, state, description = nil)
      uri = URI.parse(redirect_uri)
      q = URI.decode_www_form(uri.query.to_s)
      q << ["error", error]
      q << ["error_description", description] if description
      q << ["state", state] if state
      q << ["iss", @base_url]
      uri.query = URI.encode_www_form(q)
      [302, { "location" => uri.to_s }, []]
    end

    def json_response(status, body)
      [
        status,
        {
          "content-type" => "application/json",
          "cache-control" => "no-store"
        },
        [JSON.generate(body)]
      ]
    end
  end

  class SpikeTokenVerifier < MCP::Server::OAuth::TokenVerifier
    def initialize(oauth_provider)
      super()
      @oauth_provider = oauth_provider
    end

    def verify(token)
      @oauth_provider.verify_access_token(token)
    end
  end

  def self.build_app(port:, cimd_allowlist: {})
    base_url = "http://127.0.0.1:#{port}"
    canonical_resource = "#{base_url}/mcp"
    ui_bundle_path = File.expand_path("dist/index.html", __dir__)
    raise "Missing Phase 0 spike bundle at #{ui_bundle_path}" unless File.exist?(ui_bundle_path)

    store = SyntheticStore.new
    oauth_provider = InMemoryOAuthProvider.new(
      base_url: base_url,
      canonical_resource: canonical_resource,
      cimd_allowlist: cimd_allowlist
    )

    capabilities = MCP::Server::Capabilities.new
    capabilities.support_tools
    capabilities.support_resources
    capabilities.support_extensions(MCP::Apps.capability)

    ui_resource = MCP::Apps.ui_resource(
      uri: UI_URI,
      name: "wysiwyg_phase0_spike",
      title: "wysiwyg.md Phase 0 Spike Editor",
      description: "Single-file Milkdown Crepe spike UI",
      meta: {
        ui: {
          csp: {},
          prefersBorder: true
        }
      }
    )

    mcp_server = MCP::Server.new(
      name: "wysiwyg_md_phase0_spike",
      version: "0.1.0",
      capabilities: capabilities,
      resources: [ui_resource],
      configuration: MCP::Configuration.new(
        exception_reporter: ->(e, _ctx) { warn "SPIKE_MCP_EXCEPTION: #{e.class}: #{e.message}" }
      )
    )

    mcp_server.resources_read_handler do |params|
      unless params[:uri] == UI_URI
        raise MCP::Server::ResourceNotFoundError.new(params[:uri], params)
      end

      [
        {
          uri: UI_URI,
          mimeType: MCP::Apps::RESOURCE_MIME_TYPE,
          text: File.read(ui_bundle_path, encoding: Encoding::UTF_8),
          _meta: {
            ui: {
              csp: {},
              prefersBorder: true
            }
          }
        }
      ]
    end

    mcp_server.define_tool(
      name: "open_synthetic_doc",
      title: "Open synthetic document",
      description: "Opens synthetic Phase 0 test document",
      input_schema: {
        type: "object",
        properties: {
          id: { type: "string" }
        },
        required: ["id"],
        additionalProperties: false
      },
      annotations: {
        read_only_hint: true,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false
      },
      meta: MCP::Apps.tool_meta(resource_uri: UI_URI, legacy: true)
    ) do |id:, server_context:|
      server_context.require_scopes!("documents:read")
      doc = store.get(id)
      if doc.nil?
        MCP::Tool::Response.new(
          [{ type: "text", text: "Document not found" }],
          error: true,
          structured_content: { error: { code: "not_found", message: "Document not found" } }
        )
      else
        MCP::Tool::Response.new(
          [{ type: "text", text: "Opened #{doc[:title]} (rev #{doc[:revision]})\n\n#{doc[:markdown]}" }],
          structured_content: { document: doc }
        )
      end
    end

    mcp_server.define_tool(
      name: "save_synthetic_doc",
      title: "Save synthetic document",
      description: "Updates synthetic Phase 0 test document with revision check",
      input_schema: {
        type: "object",
        properties: {
          id: { type: "string" },
          markdown: { type: "string" },
          expected_revision: { type: "integer", minimum: 1 }
        },
        required: ["id", "markdown", "expected_revision"],
        additionalProperties: false
      },
      annotations: {
        read_only_hint: false,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: false
      },
      meta: { ui: { visibility: ["model", "app"] } }
    ) do |id:, markdown:, expected_revision:, server_context:|
      server_context.require_scopes!("documents:write")
      status, payload = store.save(id: id, markdown: markdown, expected_revision: expected_revision)
      case status
      when :ok
        MCP::Tool::Response.new(
          [{ type: "text", text: "Saved #{payload[:title]} (rev #{payload[:revision]})" }],
          structured_content: { document: payload }
        )
      when :conflict
        MCP::Tool::Response.new(
          [{ type: "text", text: "Conflict: current revision is #{payload}" }],
          error: true,
          structured_content: {
            error: {
              code: "conflict",
              message: "Document changed",
              current_revision: payload
            }
          }
        )
      else
        MCP::Tool::Response.new(
          [{ type: "text", text: "Document not found" }],
          error: true,
          structured_content: { error: { code: "not_found", message: "Document not found" } }
        )
      end
    end

    resource_metadata = MCP::Server::OAuth::ProtectedResourceMetadata.new(
      resource: canonical_resource,
      authorization_servers: [base_url],
      scopes_supported: SCOPES,
      resource_name: "wysiwyg.md Phase 0 Spike"
    )

    transport = MCP::Server::Transports::StreamableHTTPTransport.new(
      mcp_server,
      stateless: true,
      enable_json_response: true,
      serve_subscriptions_listen: false,
      allowed_origins: :any,
      token_verifier: SpikeTokenVerifier.new(oauth_provider),
      resource_metadata: resource_metadata
    )

    mcp_server.transport = transport

    router = lambda do |env|
      req = Rack::Request.new(env)
      case [req.request_method, req.path_info]
      when ["GET", "/healthz"]
        [200, { "content-type" => "application/json" }, ['{"ok":true}']]
      when ["GET", "/.well-known/oauth-authorization-server"]
        [200, { "content-type" => "application/json" }, [oauth_provider.metadata_json]]
      when ["POST", "/oauth/register"]
        oauth_provider.handle_register(req)
      when ["GET", "/oauth/authorize"]
        oauth_provider.handle_authorize(req)
      when ["POST", "/oauth/token"]
        oauth_provider.handle_token(req)
      when ["POST", "/oauth/revoke"]
        oauth_provider.handle_revoke(req)
      else
        if req.path_info == "/mcp"
          if req.options?
            [
              204,
              {
                "access-control-allow-origin" => "*",
                "access-control-allow-methods" => "POST, GET, DELETE, OPTIONS",
                "access-control-allow-headers" => "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name"
              },
              []
            ]
          else
            status, headers, body = transport.call(env)
            [status, headers.merge("access-control-allow-origin" => "*"), body]
          end
        else
          [404, { "content-type" => "application/json" }, ['{"error":"not_found"}']]
        end
      end
    end

    rack_app = MCP::Server::OAuth::ProtectedResourceMetadataMiddleware.new(router, resource_metadata)
    { app: rack_app, store: store, oauth: oauth_provider, base_url: base_url, canonical_resource: canonical_resource }
  end
end

if $PROGRAM_NAME == __FILE__
  port = Integer(ENV.fetch("SPIKE_PORT", "45678"))
  cimd_url = "https://spike-host.example.test/oauth/client.json"
  built = Phase0Spike.build_app(
    port: port,
    cimd_allowlist: {
      cimd_url => {
        "client_id" => cimd_url,
        "client_name" => "Spike CIMD Client",
        "redirect_uris" => ["http://127.0.0.1:43111/callback"]
      }
    }
  )
  server = Puma::Server.new(built[:app], nil, min_threads: 1, max_threads: 4)
  server.add_tcp_listener("127.0.0.1", port)
  trap("INT") { server.stop(true); exit(0) }
  trap("TERM") { server.stop(true); exit(0) }
  server.run
  $stdout.sync = true
  puts "SPIKE_READY #{built[:base_url]}"
  sleep
end
