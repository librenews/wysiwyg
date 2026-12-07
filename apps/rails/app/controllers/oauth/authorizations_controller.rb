# frozen_string_literal: true

require "mcp"
require "uri"

module Oauth
  class AuthorizationsController < Doorkeeper::AuthorizationsController
    include Authentication
    layout "application"

    # Doorkeeper runs its own `authenticate_resource_owner!` block; skip ApplicationController's duplicate hook
    skip_before_action :require_authentication, raise: false
    before_action :resolve_cimd_client_if_needed
    before_action :validate_pkce_and_resource_binding!, only: %i[new create]

    private

    def resolve_cimd_client_if_needed
      cid = params[:client_id].to_s
      return if cid.empty?
      return unless cid.start_with?("http://", "https://")
      return unless WysiwygConfig.allow_cimd?

      Oauth::CimdResolver.resolve_application!(cid)
    rescue Oauth::CimdResolver::ResolutionError => e
      render json: { error: "invalid_client", error_description: e.message }, status: :bad_request
    end

    def validate_pkce_and_resource_binding!
      # Require PKCE S256 for ALL authorization requests (public and confidential clients alike)
      if params[:code_challenge].to_s.strip.empty? || params[:code_challenge_method].to_s != "S256"
        render json: {
          error: "invalid_request",
          error_description: "PKCE with code_challenge_method=S256 is required"
        }, status: :bad_request
        return
      end

      canonical_resource = MCP::Client::OAuth::Discovery.canonicalize_url(
        WysiwygConfig.canonical_mcp_resource_url(request)
      )

      if params[:resource].present?
        requested_resource = begin
          MCP::Client::OAuth::Discovery.canonicalize_url(params[:resource].to_s)
        rescue URI::InvalidURIError, ArgumentError
          nil
        end

        unless requested_resource == canonical_resource
          render json: {
            error: "invalid_target",
            error_description: "Requested resource does not match canonical MCP resource"
          }, status: :bad_request
          return
        end
      end

      # Bind canonical resource onto grant via Doorkeeper custom_access_token_attributes
      params[:resource] = canonical_resource
    end

    def redirect_or_render(auth)
      if auth.redirectable? && !pre_auth.form_post_response? && !Doorkeeper.configuration.api_only
        redirect_to append_issuer_to_uri(auth.redirect_uri), allow_other_host: true
      else
        super
      end
    end

    def append_issuer_to_uri(raw_uri)
      uri = URI.parse(raw_uri)
      pairs = URI.decode_www_form(uri.query.to_s)
      unless pairs.any? { |k, _| k == "iss" }
        pairs << ["iss", WysiwygConfig.issuer_url(request)]
      end
      uri.query = URI.encode_www_form(pairs)
      uri.to_s
    rescue URI::InvalidURIError
      raw_uri
    end
  end
end
