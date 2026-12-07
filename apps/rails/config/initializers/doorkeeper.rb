# frozen_string_literal: true

Doorkeeper.configure do
  orm :active_record

  resource_owner_authenticator do
    if (session_record = Session.find_by(id: cookies.signed[:session_id]))
      Current.session = session_record
      user = session_record.user
      if WysiwygConfig.require_email_verification_for_oauth? && !user.email_verified?
        redirect_to account_verification_notice_url(return_to: request.fullpath),
          alert: "Please verify your email address before authorizing an MCP client."
        nil
      else
        user
      end
    else
      redirect_to new_session_url(return_to: request.fullpath)
      nil
    end
  end

  admin_authenticator do
    head :forbidden
  end

  # OAuth 2.1 Authorization Code + PKCE S256 + Refresh Tokens only (no implicit or password grants)
  grant_flows %w[authorization_code]
  use_refresh_token
  force_pkce
  pkce_code_challenge_methods %w[S256]

  # Store SHA-256 hashes of tokens, grants, and application secrets in PostgreSQL
  hash_token_secrets
  hash_application_secrets

  # Least-privilege MCP document scopes
  default_scopes :"documents:read"
  optional_scopes :"documents:write"
  enforce_configured_scopes

  # Propagate RFC 8707 canonical MCP resource binding across grants, access tokens, and refreshes
  custom_access_token_attributes [:resource]

  access_token_expires_in 1.hour
  authorization_code_expires_in 5.minutes

  # Enforce HTTPS for web redirect URIs while permitting RFC 8252 loopback HTTP and custom native schemes
  force_ssl_in_redirect_uri do |uri|
    scheme = uri.scheme.to_s.downcase
    if scheme == "http"
      host = uri.host.to_s.downcase.delete_prefix("[").delete_suffix("]")
      !(host == "localhost" || host == "::1" || host.start_with?("127."))
    elsif scheme == "https"
      false
    else
      # Custom native app scheme (non-http/https); script schemes are forbidden below
      false
    end
  end

  forbid_redirect_uri do |uri|
    scheme = uri.scheme.to_s.downcase
    scheme.empty? || %w[javascript data vbscript file blob about].include?(scheme) || !uri.fragment.nil?
  end
end
