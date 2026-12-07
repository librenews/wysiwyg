# frozen_string_literal: true

require "json"

module Oauth
  # Deprecated legacy Dynamic Client Registration (RFC 7591) compatibility endpoint.
  # Rate-limited by Rack::Attack and disableable via `ALLOW_LEGACY_DCR=false`.
  class DynamicRegistrationsController < ActionController::API
    MAX_BODY_BYTES = 16 * 1024

    def create
      unless WysiwygConfig.allow_legacy_dcr?
        render json: { error: "registration_not_supported" }, status: :not_found
        return
      end

      raw_body = request.raw_post.to_s
      if raw_body.bytesize > MAX_BODY_BYTES
        render json: { error: "invalid_client_metadata", error_description: "Payload too large" }, status: :payload_too_large
        return
      end

      payload = JSON.parse(raw_body)
      unless payload.is_a?(Hash)
        render json: { error: "invalid_client_metadata" }, status: :bad_request
        return
      end

      if payload.key?("client_id")
        render json: { error: "invalid_client_metadata", error_description: "client_id must not be supplied during DCR" }, status: :bad_request
        return
      end

      redirects = payload["redirect_uris"]
      unless redirects.is_a?(Array) && !redirects.empty? && redirects.length <= 10 && redirects.all?(String)
        render json: { error: "invalid_redirect_uri", error_description: "redirect_uris must be a non-empty array of strings" }, status: :bad_request
        return
      end

      redirects.each do |uri|
        Oauth::CimdResolver.validate_redirect_uri!(uri)
      end

      auth_method = payload["token_endpoint_auth_method"] || "none"
      unless auth_method == "none"
        render json: { error: "invalid_client_metadata", error_description: "Dynamic registration only issues public PKCE clients" }, status: :bad_request
        return
      end

      client_name = payload["client_name"].to_s.strip
      client_name = "MCP Client" if client_name.empty?
      client_name = client_name.slice(0, 200)

      app = Doorkeeper::Application.create!(
        name: client_name,
        redirect_uri: redirects.uniq.join("\n"),
        scopes: WysiwygConfig::OAUTH_SCOPES.join(" "),
        confidential: false,
        secret: nil,
        registration_source: "dcr"
      )

      response.set_header("Cache-Control", "no-store")
      render json: {
        client_id: app.uid,
        client_id_issued_at: app.created_at.to_i,
        client_name: app.name,
        redirect_uris: redirects.uniq,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none"
      }, status: :created
    rescue JSON::ParserError
      render json: { error: "invalid_client_metadata", error_description: "Invalid JSON" }, status: :bad_request
    rescue Oauth::CimdResolver::ResolutionError, ActiveRecord::RecordInvalid => e
      render json: { error: "invalid_redirect_uri", error_description: e.message }, status: :bad_request
    end
  end
end
