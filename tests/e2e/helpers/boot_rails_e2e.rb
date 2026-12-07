# frozen_string_literal: true

# Boots the Rails application on an ephemeral loopback port in RAILS_ENV=test
# with real CSRF forgery protection enabled, capturing outbound ActionMailer messages
# to E2E_MAILBOX_FILE so Playwright can follow real email verification links.

ENV["RAILS_ENV"] = "test"
port = Integer(ENV.fetch("E2E_RAILS_PORT"))
mailbox_file = ENV.fetch("E2E_MAILBOX_FILE")
cimd_url = ENV.fetch("E2E_CIMD_URL", "https://e2e-host.example.test/oauth/client.json")
callback_uri = ENV.fetch("E2E_CALLBACK_URI", "http://127.0.0.1:43210/oauth/callback")

ENV["APP_BASE_URL"] = "http://127.0.0.1:#{port}"

require_relative "../../../apps/rails/config/boot"
require_relative "../../../apps/rails/config/environment"
require "puma"

# Enable real browser CSRF protection for E2E verification
ActionController::Base.allow_forgery_protection = true
Rails.application.config.action_mailer.default_url_options = { host: "127.0.0.1", port: port }

# Clean database state for isolated E2E run
Document.delete_all
Doorkeeper::AccessToken.delete_all
Doorkeeper::AccessGrant.delete_all
Doorkeeper::Application.delete_all
AccountToken.delete_all
Session.delete_all
User.delete_all

# Stub CIMD external HTTPS fetch in offline local E2E environment while keeping full SSRF/PKCE/OAuth pipeline active
Oauth::CimdResolver.test_dns_resolver = ->(_host) { ["93.184.216.34"] }
Oauth::CimdResolver.test_fetcher = lambda do |url|
  raise Oauth::CimdResolver::ResolutionError, "Unexpected CIMD URL #{url}" unless url == cimd_url

  JSON.generate(
    client_id: cimd_url,
    client_name: "Playwright MCP Apps Host",
    token_endpoint_auth_method: "none",
    redirect_uris: [callback_uri]
  )
end

# Write each delivered email body to mailbox_file for Playwright retrieval
ActiveSupport::Notifications.subscribe("deliver.action_mailer") do |*_args|
  latest = ActionMailer::Base.deliveries.last
  if latest
    File.write(mailbox_file, latest.body.encoded, encoding: Encoding::UTF_8)
  end
end

server = Puma::Server.new(Rails.application, nil, min_threads: 1, max_threads: 4)
server.add_tcp_listener("127.0.0.1", port)
server.run

$stdout.sync = true
puts "RAILS_E2E_READY http://127.0.0.1:#{port}"

trap("TERM") { server.stop(true); exit 0 }
trap("INT")  { server.stop(true); exit 0 }

sleep
