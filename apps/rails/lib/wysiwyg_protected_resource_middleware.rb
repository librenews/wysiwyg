# frozen_string_literal: true

require "mcp"

# Serves RFC 9728 Protected Resource Metadata at `/.well-known/oauth-protected-resource/mcp`
# using the official `MCP::Server::OAuth::ProtectedResourceMetadataMiddleware`, resolving
# canonical `APP_BASE_URL` (or loopback request base URL in development/test).
class WysiwygProtectedResourceMiddleware
  WELL_KNOWN_PATH = "/.well-known/oauth-protected-resource/mcp"

  def initialize(app)
    @app = app
  end

  def call(env)
    return @app.call(env) unless env["PATH_INFO"] == WELL_KNOWN_PATH

    req = Rack::Request.new(env)
    base_url = WysiwygConfig.issuer_url(req)
    metadata = MCP::Server::OAuth::ProtectedResourceMetadata.new(
      resource: "#{base_url}/mcp",
      authorization_servers: [base_url],
      scopes_supported: WysiwygConfig::OAUTH_SCOPES,
      resource_name: "wysiwyg.md"
    )

    delegate = MCP::Server::OAuth::ProtectedResourceMetadataMiddleware.new(@app, metadata)
    delegate.call(env)
  end
end
