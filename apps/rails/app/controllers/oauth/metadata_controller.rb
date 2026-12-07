# frozen_string_literal: true

module Oauth
  class MetadataController < ActionController::API
    def show
      issuer = WysiwygConfig.issuer_url(request)
      payload = {
        issuer: issuer,
        authorization_endpoint: "#{issuer}/oauth/authorize",
        token_endpoint: "#{issuer}/oauth/token",
        revocation_endpoint: "#{issuer}/oauth/revoke",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: WysiwygConfig::OAUTH_SCOPES,
        client_id_metadata_document_supported: WysiwygConfig.allow_cimd?,
        authorization_response_iss_parameter_supported: true
      }
      if WysiwygConfig.allow_legacy_dcr?
        payload[:registration_endpoint] = "#{issuer}/oauth/register"
      end

      response.set_header("Cache-Control", "public, max-age=3600")
      response.set_header("Access-Control-Allow-Origin", "*")
      render json: payload
    end
  end
end
