# frozen_string_literal: true

module WysiwygConfig
  OAUTH_SCOPES = ["documents:read", "documents:write"].freeze
  UI_RESOURCE_URI = "ui://wysiwyg/editor-v1.html"
  UI_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app"

  module_function

  def app_base_url
    raw = ENV["APP_BASE_URL"].to_s.strip
    return nil if raw.empty?

    raw.delete_suffix("/")
  end

  def issuer_url(request = nil)
    configured = app_base_url
    return configured if configured

    if Rails.env.production?
      raise "APP_BASE_URL must be configured in production (e.g. https://wysiwyg.example.com)"
    end

    if request
      "#{request.scheme}://#{request.host_with_port}"
    else
      "http://127.0.0.1:3000"
    end
  end

  def canonical_mcp_resource_url(request = nil)
    "#{issuer_url(request)}/mcp"
  end

  def max_markdown_bytes
    Integer(ENV.fetch("MAX_MARKDOWN_BYTES", "262144"))
  end

  def max_title_chars
    Integer(ENV.fetch("MAX_TITLE_CHARS", "200"))
  end

  def default_list_limit
    Integer(ENV.fetch("DEFAULT_LIST_LIMIT", "20"))
  end

  def max_list_limit
    Integer(ENV.fetch("MAX_LIST_LIMIT", "50"))
  end

  def max_mcp_request_bytes
    Integer(ENV.fetch("MAX_MCP_REQUEST_BYTES", (1024 * 1024).to_s))
  end

  def allow_cimd?
    ENV.fetch("ALLOW_CIMD", "true") == "true"
  end

  def allow_legacy_dcr?
    ENV.fetch("ALLOW_LEGACY_DCR", "true") == "true"
  end

  def require_email_verification_for_oauth?
    ENV.fetch("REQUIRE_VERIFIED_EMAIL_FOR_OAUTH", "true") == "true"
  end

  def mcp_editor_bundle_path
    configured = ENV["MCP_EDITOR_BUNDLE_PATH"].to_s.strip
    if configured.empty?
      Rails.root.join("../../apps/mcp-editor/dist/editor-v1.html").expand_path.to_s
    else
      File.expand_path(configured)
    end
  end

  def read_mcp_editor_bundle!
    path = mcp_editor_bundle_path
    unless File.file?(path)
      raise "Compiled MCP editor bundle is missing at #{path}. Run `npm run build:mcp` before serving UI resources."
    end

    File.read(path, encoding: Encoding::UTF_8)
  end
end
