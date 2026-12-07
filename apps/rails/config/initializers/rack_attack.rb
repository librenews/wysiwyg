# frozen_string_literal: true

class Rack::Attack
  Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new

  def self.rate_limit_enabled?
    !Rails.env.test? || ENV["ENABLE_RACK_ATTACK_IN_TEST"] == "true"
  end

  throttle("auth/login/ip", limit: 15, period: 1.minute) do |req|
    req.ip if rate_limit_enabled? && req.post? && req.path == "/session"
  end

  throttle("auth/registration/ip", limit: 10, period: 5.minutes) do |req|
    req.ip if rate_limit_enabled? && req.post? && req.path == "/registration"
  end

  throttle("auth/password_reset/ip", limit: 10, period: 5.minutes) do |req|
    req.ip if rate_limit_enabled? && req.post? && req.path == "/password_resets"
  end

  throttle("oauth/register/ip", limit: 15, period: 5.minutes) do |req|
    req.ip if rate_limit_enabled? && req.post? && req.path == "/oauth/register"
  end

  throttle("oauth/token/ip", limit: 60, period: 1.minute) do |req|
    req.ip if rate_limit_enabled? && req.post? && req.path == "/oauth/token"
  end

  throttle("mcp/requests/ip", limit: 300, period: 1.minute) do |req|
    req.ip if rate_limit_enabled? && req.path == "/mcp"
  end

  self.throttled_responder = lambda do |request|
    retry_after = (request.env["rack.attack.match_data"] || {})[:period] || 60
    headers = {
      "Content-Type" => "application/json",
      "Retry-After" => retry_after.to_s
    }
    [429, headers, ['{"error":"rate_limited","message":"Too many requests. Please retry later."}']]
  end
end
