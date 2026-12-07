# frozen_string_literal: true

require "mcp"

module Oauth
  # Authoritative server-side bearer token verifier for `/mcp`.
  # Validates Doorkeeper SHA-256 hashed access tokens against expiry, revocation,
  # user existence, and canonical RFC 8707 `/mcp` resource binding.
  class TokenVerifier < MCP::Server::OAuth::TokenVerifier
    def initialize(expected_resource:, issuer:)
      super()
      require_expected_claim!(:resource, expected_resource)
      require_expected_claim!(:issuer, issuer)
      @expected_resource = MCP::Client::OAuth::Discovery.canonicalize_url(expected_resource)
      @issuer = issuer
    end

    def verify(raw_token)
      token_record = Doorkeeper::AccessToken.by_token(raw_token.to_s)
      raise MCP::Server::OAuth::InvalidTokenError, "Invalid access token" if token_record.nil?
      raise MCP::Server::OAuth::InvalidTokenError, "Access token has been revoked" if token_record.revoked?
      raise MCP::Server::OAuth::InvalidTokenError, "Access token has expired" if token_record.expired?

      if token_record.resource_owner_id.blank?
        raise MCP::Server::OAuth::InvalidTokenError, "Access token is not bound to a user"
      end

      user = User.find_by(id: token_record.resource_owner_id)
      raise MCP::Server::OAuth::InvalidTokenError, "Account not found" if user.nil?

      bound_resource = token_record.resource.to_s
      if bound_resource.empty? || MCP::Client::OAuth::Discovery.canonicalize_url(bound_resource) != @expected_resource
        raise MCP::Server::OAuth::InvalidTokenError, "Access token is not valid for this MCP resource"
      end

      expires_at = if token_record.expires_in
        (token_record.created_at + token_record.expires_in.seconds).to_i
      end

      if expires_at && expires_at <= Time.now.to_i
        raise MCP::Server::OAuth::InvalidTokenError, "Access token has expired"
      end

      MCP::Server::OAuth::AccessToken.new(
        token: raw_token,
        client_id: token_record.application&.uid,
        scopes: token_record.scopes.to_a,
        expires_at: expires_at,
        subject: user.id,
        issuer: @issuer,
        audience: @expected_resource,
        resource: @expected_resource,
        claims: {
          "user_id" => user.id,
          "application_id" => token_record.application_id
        }
      )
    end
  end
end
