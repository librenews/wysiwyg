# frozen_string_literal: true

require "mcp"

module Oauth
  class TokensController < Doorkeeper::TokensController
    before_action :resolve_cimd_client_on_token_if_needed, only: %i[create revoke]
    before_action :validate_resource_parameter!, only: :create

    private

    def resolve_cimd_client_on_token_if_needed
      cid = params[:client_id].to_s
      return if cid.empty?
      return unless Oauth::CimdResolver.cimd_client_id?(cid)
      return if Doorkeeper::Application.exists?(uid: cid)

      Oauth::CimdResolver.resolve_application!(cid)
    rescue Oauth::CimdResolver::ResolutionError => e
      render json: { error: "invalid_client", error_description: e.message }, status: :unauthorized
    end

    def validate_resource_parameter!
      canonical = MCP::Client::OAuth::Discovery.canonicalize_url(
        WysiwygConfig.canonical_mcp_resource_url(request)
      )

      if params[:resource].present?
        requested = begin
          MCP::Client::OAuth::Discovery.canonicalize_url(params[:resource].to_s)
        rescue URI::InvalidURIError, ArgumentError
          nil
        end

        unless requested == canonical
          render json: {
            error: "invalid_target",
            error_description: "Requested resource does not match canonical MCP resource"
          }, status: :bad_request
          return
        end
      end

      case params[:grant_type].to_s
      when "authorization_code"
        grant = Doorkeeper::AccessGrant.by_token(params[:code].to_s)
        if grant && grant.resource.present? && MCP::Client::OAuth::Discovery.canonicalize_url(grant.resource) != canonical
          render json: {
            error: "invalid_target",
            error_description: "Authorization grant is bound to a different resource"
          }, status: :bad_request
        end
      when "refresh_token"
        rt = Doorkeeper::AccessToken.by_refresh_token(params[:refresh_token].to_s)
        if rt && rt.resource.present? && MCP::Client::OAuth::Discovery.canonicalize_url(rt.resource) != canonical
          render json: {
            error: "invalid_target",
            error_description: "Refresh token is bound to a different resource"
          }, status: :bad_request
        end
      end
    end
  end
end
