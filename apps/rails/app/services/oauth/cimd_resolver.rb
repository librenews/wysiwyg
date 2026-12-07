# frozen_string_literal: true

require "ipaddr"
require "json"
require "mcp"
require "net/http"
require "openssl"
require "resolv"
require "uri"

module Oauth
  # SSRF-hardened Client ID Metadata Document (CIMD) resolver per MCP 2026-07-28 authorization spec.
  # Enforces HTTPS-only, non-root URL without query/fragment/userinfo/dot-segments, DNS resolution
  # blocking all private/loopback/link-local/CGNAT/unspecified IP ranges, pinned socket IP against
  # DNS rebinding, zero redirects, 3-second connect/read timeouts, 32 KiB max body, and exact
  # `client_id` + `redirect_uris` validation.
  class CimdResolver
    MAX_DOCUMENT_BYTES = 32 * 1024
    TIMEOUT_SECONDS = 3
    CACHE_TTL = 10.minutes

    class ResolutionError < StandardError; end

    FORBIDDEN_IPV4_RANGES = [
      IPAddr.new("0.0.0.0/8"),
      IPAddr.new("10.0.0.0/8"),
      IPAddr.new("100.64.0.0/10"),
      IPAddr.new("127.0.0.0/8"),
      IPAddr.new("169.254.0.0/16"),
      IPAddr.new("172.16.0.0/12"),
      IPAddr.new("192.0.0.0/24"),
      IPAddr.new("192.168.0.0/16"),
      IPAddr.new("198.18.0.0/15"),
      IPAddr.new("224.0.0.0/4"),
      IPAddr.new("240.0.0.0/4")
    ].freeze

    FORBIDDEN_IPV6_RANGES = [
      IPAddr.new("::/128"),
      IPAddr.new("::1/128"),
      IPAddr.new("::/96"),
      IPAddr.new("fc00::/7"),
      IPAddr.new("fe80::/10"),
      IPAddr.new("ff00::/8")
    ].freeze

    cattr_accessor :test_fetcher
    cattr_accessor :test_dns_resolver

    def self.cimd_client_id?(client_id)
      MCP::Client::OAuth::Discovery.client_id_metadata_document_url?(client_id.to_s)
    end

    def self.resolve_application!(client_id)
      raise ResolutionError, "CIMD is disabled" unless WysiwygConfig.allow_cimd?
      unless cimd_client_id?(client_id)
        raise ResolutionError, "Invalid CIMD client_id URL (must be HTTPS non-root URL without query, fragment, userinfo, dot-segments, or private host)"
      end

      existing = Doorkeeper::Application.find_by(uid: client_id)
      if existing && existing.registration_source == "cimd" && existing.cimd_fetched_at && existing.cimd_fetched_at > CACHE_TTL.ago
        return existing
      end
      if existing && existing.registration_source != "cimd"
        return existing
      end

      raw_json = fetch_document_bytes!(client_id)
      metadata = parse_and_validate_metadata!(client_id, raw_json)

      app = existing || Doorkeeper::Application.new(uid: client_id)
      app.assign_attributes(
        name: metadata.fetch("client_name"),
        redirect_uri: metadata.fetch("redirect_uris").join("\n"),
        scopes: WysiwygConfig::OAUTH_SCOPES.join(" "),
        confidential: false,
        secret: nil,
        registration_source: "cimd",
        cimd_fetched_at: Time.current
      )
      app.save!
      app
    end

    def self.public_ip_address?(ip_str)
      addr = IPAddr.new(ip_str)
      addr = addr.native if addr.ipv6? && addr.ipv4_mapped?
      ranges = addr.ipv4? ? FORBIDDEN_IPV4_RANGES : FORBIDDEN_IPV6_RANGES
      ranges.none? { |r| r.include?(addr) }
    rescue IPAddr::Error
      false
    end

    def self.fetch_document_bytes!(url)
      uri = URI.parse(url)
      raise ResolutionError, "CIMD URL must use https" unless uri.scheme&.downcase == "https"
      raise ResolutionError, "CIMD host invalid" if MCP::Client::OAuth::Discovery.private_network_host?(uri.host)

      resolved_ips = if test_dns_resolver
        Array(test_dns_resolver.call(uri.host))
      elsif test_fetcher
        ["93.184.216.34"]
      else
        Resolv.getaddresses(uri.host)
      end

      raise ResolutionError, "Unable to resolve CIMD host" if resolved_ips.empty?
      unless resolved_ips.all? { |ip| public_ip_address?(ip) }
        raise ResolutionError, "CIMD host resolves to forbidden private or local IP range"
      end

      if test_fetcher
        body = test_fetcher.call(url)
        raise ResolutionError, "CIMD metadata exceeds #{MAX_DOCUMENT_BYTES} bytes" if body.bytesize > MAX_DOCUMENT_BYTES

        return body
      end

      pinned_ip = resolved_ips.first
      http = Net::HTTP.new(uri.host, uri.port)
      http.ipaddr = pinned_ip
      http.use_ssl = true
      http.verify_mode = OpenSSL::SSL::VERIFY_PEER
      http.open_timeout = TIMEOUT_SECONDS
      http.read_timeout = TIMEOUT_SECONDS

      req = Net::HTTP::Get.new(uri.request_uri)
      req["Accept"] = "application/json"
      req["User-Agent"] = "wysiwyg.md-oauth-cimd/0.1.0"

      buffer = +""
      http.start do |conn|
        conn.request(req) do |resp|
          # Reject all redirects (3xx) and non-200 responses
          unless resp.is_a?(Net::HTTPOK)
            raise ResolutionError, "CIMD endpoint returned HTTP #{resp.code}"
          end

          resp.read_body do |chunk|
            buffer << chunk
            if buffer.bytesize > MAX_DOCUMENT_BYTES
              raise ResolutionError, "CIMD metadata exceeds #{MAX_DOCUMENT_BYTES} bytes"
            end
          end
        end
      end

      buffer
    rescue SocketError, SystemCallError, Timeout::Error, OpenSSL::SSL::SSLError, URI::InvalidURIError => e
      raise ResolutionError, "Failed to fetch CIMD metadata: #{e.class}"
    end

    def self.parse_and_validate_metadata!(expected_url, raw_json)
      doc = JSON.parse(raw_json)
      raise ResolutionError, "CIMD metadata must be a JSON object" unless doc.is_a?(Hash)

      unless doc["client_id"] == expected_url
        raise ResolutionError, "CIMD client_id does not match fetched document URL"
      end

      client_name = doc["client_name"].to_s.strip
      client_name = URI.parse(expected_url).host if client_name.empty?
      if client_name.length > 200
        raise ResolutionError, "CIMD client_name exceeds 200 characters"
      end

      auth_method = doc["token_endpoint_auth_method"]
      if auth_method && auth_method != "none"
        raise ResolutionError, "CIMD clients must use public token_endpoint_auth_method 'none'"
      end

      redirects = doc["redirect_uris"]
      unless redirects.is_a?(Array) && !redirects.empty? && redirects.length <= 20 && redirects.all?(String)
        raise ResolutionError, "CIMD redirect_uris must be a non-empty array of strings"
      end

      redirects.each do |r_uri|
        validate_redirect_uri!(r_uri)
      end

      {
        "client_id" => expected_url,
        "client_name" => client_name,
        "redirect_uris" => redirects.uniq
      }
    rescue JSON::ParserError
      raise ResolutionError, "CIMD metadata is not valid JSON"
    end

    def self.validate_redirect_uri!(raw_uri)
      parsed = URI.parse(raw_uri)
      scheme = parsed.scheme.to_s.downcase
      raise ResolutionError, "Invalid redirect URI scheme" if scheme.empty?
      raise ResolutionError, "Redirect URI must not include fragment" unless parsed.fragment.nil?
      if %w[javascript data vbscript file blob about].include?(scheme)
        raise ResolutionError, "Unsafe redirect URI scheme"
      end
      if scheme == "http" && !MCP::Client::OAuth::Discovery.secure_url?(raw_uri)
        raise ResolutionError, "HTTP redirect URIs are only allowed on loopback"
      end
    rescue URI::InvalidURIError
      raise ResolutionError, "Malformed redirect URI"
    end
  end
end
