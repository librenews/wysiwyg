require_relative "boot"

require "rails"
require "active_model/railtie"
require "active_job/railtie"
require "active_record/railtie"
require "action_controller/railtie"
require "action_mailer/railtie"
require "action_view/railtie"
require "rails/test_unit/railtie"

Bundler.require(*Rails.groups)

require_relative "../lib/wysiwyg_protected_resource_middleware"

module WysiwygMd
  class Application < Rails::Application
    config.load_defaults 8.1
    config.autoload_lib(ignore: %w[assets tasks])

    config.generators do |g|
      g.orm :active_record, primary_key_type: :uuid
      g.system_tests = nil
    end

    # Separate browser session cookie; never used by /mcp bearer authentication
    config.session_store :cookie_store,
      key: "_wysiwyg_md_session",
      httponly: true,
      same_site: :lax,
      secure: Rails.env.production?

    config.middleware.use Rack::Attack
    config.middleware.insert_before 0, WysiwygProtectedResourceMiddleware
  end
end
