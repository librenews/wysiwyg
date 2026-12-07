# frozen_string_literal: true

require "mcp"
require "uri"

module Mcp
  # Standalone Rack endpoint mounted at `/mcp`.
  # Isolated from browser cookie/session authentication and CSRF forms:
  # authenticates exclusively via OAuth 2.1 Bearer tokens bound to `/mcp`.
  # CORS is denied by default unless `MCP_ALLOWED_CORS_ORIGINS` explicitly allowlists origins.
  class RackEndpoint
    def call(env)
      req = Rack::Request.new(env)
      allowed_cors_origins = configured_cors_origins

      if req.options?
        origin = req.get_header("HTTP_ORIGIN")
        if origin && allowed_cors_origins.include?(origin)
          return [
            204,
            cors_headers_for(origin).merge(
              "access-control-allow-methods" => "POST, GET, DELETE, OPTIONS",
              "access-control-allow-headers" => "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name"
            ),
            []
          ]
        end
        return [403, { "content-type" => "application/json" }, ['{"error":"cors_origin_denied"}']]
      end

      issuer = WysiwygConfig.issuer_url(req)
      canonical_resource = "#{issuer}/mcp"
      issuer_host = URI.parse(issuer).host

      resource_metadata = MCP::Server::OAuth::ProtectedResourceMetadata.new(
        resource: canonical_resource,
        authorization_servers: [issuer],
        scopes_supported: WysiwygConfig::OAUTH_SCOPES,
        resource_name: "wysiwyg.md"
      )

      server = Mcp::ServerFactory.build_server
      allowed_hosts = [issuer_host, req.host].compact.uniq
      allowed_origins = allowed_cors_origins.empty? ? nil : allowed_cors_origins

      transport = MCP::Server::Transports::StreamableHTTPTransport.new(
        server,
        stateless: true,
        enable_json_response: true,
        serve_subscriptions_listen: false,
        max_request_bytes: WysiwygConfig.max_mcp_request_bytes,
        allowed_hosts: allowed_hosts,
        allowed_origins: allowed_origins,
        token_verifier: Oauth::TokenVerifier.new(expected_resource: canonical_resource, issuer: issuer),
        required_scopes: ["documents:read"],
        scope_matcher: lambda { |req_scope, granted|
          granted.include?(req_scope) || (req_scope == "documents:read" && granted.include?("documents:write"))
        },
        resource_metadata: resource_metadata
      )
      server.transport = transport

      status, headers, body = transport.call(env)

      origin = req.get_header("HTTP_ORIGIN")
      if origin && allowed_cors_origins.include?(origin)
        headers = headers.merge(cors_headers_for(origin))
      end

      [status, headers, body]
    end

    private

    def configured_cors_origins
      ENV["MCP_ALLOWED_CORS_ORIGINS"].to_s.split(",").map(&:strip).reject(&:empty?)
    end

    def cors_headers_for(origin)
      {
        "access-control-allow-origin" => origin,
        "vary" => "Origin"
      }
    end
  end
end
