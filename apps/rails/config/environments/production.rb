require "active_support/core_ext/integer/time"
require "uri"

Rails.application.configure do
  config.enable_reloading = false
  config.eager_load = true
  config.consider_all_requests_local = false
  config.action_controller.perform_caching = true
  config.public_file_server.headers = { "cache-control" => "public, max-age=#{1.year.to_i}" }

  config.assume_ssl = ENV.fetch("ASSUME_SSL", "true") == "true"
  config.force_ssl = ENV.fetch("FORCE_SSL", "true") == "true"
  config.ssl_options = {
    redirect: { exclude: ->(request) { request.path == "/healthz" || request.path == "/up" } }
  }

  config.log_tags = [:request_id]
  config.logger = ActiveSupport::TaggedLogging.logger($stdout)
  config.log_level = ENV.fetch("RAILS_LOG_LEVEL", "info")
  config.silence_healthcheck_path = "/healthz"
  config.active_support.report_deprecations = false

  config.cache_store = :memory_store

  base_url = ENV["APP_BASE_URL"].to_s.strip
  if !base_url.empty?
    parsed = URI.parse(base_url)
    config.action_mailer.default_url_options = {
      protocol: parsed.scheme || "https",
      host: parsed.host,
      port: (parsed.port && parsed.port != parsed.default_port) ? parsed.port : nil
    }.compact
    config.hosts << parsed.host if parsed.host
  else
    config.action_mailer.default_url_options = { host: "localhost" }
  end

  if ENV["SMTP_ADDRESS"].present?
    config.action_mailer.delivery_method = :smtp
    config.action_mailer.raise_delivery_errors = true
    config.action_mailer.smtp_settings = {
      address: ENV.fetch("SMTP_ADDRESS"),
      port: Integer(ENV.fetch("SMTP_PORT", "587")),
      domain: ENV["SMTP_DOMAIN"],
      user_name: ENV["SMTP_USERNAME"],
      password: ENV["SMTP_PASSWORD"],
      authentication: ENV.fetch("SMTP_AUTH", "plain").to_sym,
      enable_starttls_auto: ENV.fetch("SMTP_STARTTLS", "true") == "true"
    }.compact
  end

  config.i18n.fallbacks = true
  config.active_record.dump_schema_after_migration = false
  config.active_record.attributes_for_inspect = [:id]
  config.host_authorization = {
    exclude: ->(request) { request.path == "/healthz" || request.path == "/up" }
  }
end
