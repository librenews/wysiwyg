# frozen_string_literal: true

module Authentication
  extend ActiveSupport::Concern

  included do
    before_action :resume_session
    before_action :require_authentication
    helper_method :authenticated?, :current_user
  end

  class_methods do
    def allow_unauthenticated_access(**options)
      skip_before_action :require_authentication, **options
    end
  end

  private

  def authenticated?
    Current.user.present?
  end

  def current_user
    Current.user
  end

  def require_authentication
    return if authenticated?

    redirect_to new_session_path(return_to: request.fullpath)
  end

  def resume_session
    if (session_id = cookies.signed[:session_id])
      Current.session = Session.includes(:user).find_by(id: session_id)
    end
  end

  def start_new_session_for(user)
    user.sessions.create!(
      user_agent: request.user_agent.to_s.slice(0, 500),
      ip_address: request.remote_ip
    ).tap do |new_session|
      Current.session = new_session
      reset_session
      cookies.signed[:session_id] = {
        value: new_session.id,
        httponly: true,
        same_site: :lax,
        secure: Rails.env.production? || request.ssl?,
        expires: 14.days.from_now
      }
    end
  end

  def terminate_session
    Current.session&.destroy
    Current.session = nil
    reset_session
    cookies.delete(:session_id)
    response.set_header("Clear-Site-Data", '"cookies", "storage", "cache"')
  end

  def safe_return_to_path(candidate)
    path = candidate.to_s
    if path.start_with?("/") && !path.start_with?("//") && !path.include?("\n") && !path.include?("\r")
      path
    else
      root_path
    end
  end
end
