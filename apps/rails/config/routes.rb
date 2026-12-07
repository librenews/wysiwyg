# frozen_string_literal: true

Rails.application.routes.draw do
  root "home#index"

  get "/healthz", to: "health#show"
  get "/up", to: "health#show"

  # Account registration, login/logout, email verification, password reset
  resource :registration, only: %i[new create]
  resource :session, only: %i[new create destroy]

  get  "/email_verification/notice", to: "email_verifications#notice", as: :account_verification_notice
  post "/email_verification",        to: "email_verifications#create", as: :email_verification
  get  "/email_verification/verify", to: "email_verifications#consume", as: :consume_email_verification

  resources :password_resets, only: %i[new create edit update], param: :token

  namespace :account do
    resources :connections, only: %i[index destroy]
  end

  # RFC 8414 OAuth 2.0 Authorization Server Metadata & optional legacy DCR
  get  "/.well-known/oauth-authorization-server", to: "oauth/metadata#show"
  post "/oauth/register", to: "oauth/dynamic_registrations#create"

  # Doorkeeper OAuth 2.1 Authorization Code + PKCE + Revocation endpoints
  use_doorkeeper do
    controllers authorizations: "oauth/authorizations",
                tokens: "oauth/tokens"
    skip_controllers :applications, :authorized_applications, :token_info
  end

  # Authenticated MCP Streamable HTTP endpoint (separate Bearer-token security boundary)
  match "/mcp", to: Mcp::RackEndpoint.new, via: %i[get post delete options]
end
