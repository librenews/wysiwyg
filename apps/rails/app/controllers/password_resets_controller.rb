# frozen_string_literal: true

class PasswordResetsController < ApplicationController
  allow_unauthenticated_access

  GENERIC_RESET_NOTICE = "If an account exists for that email address, password reset instructions have been sent."

  def new; end

  def create
    normalized = params[:email_address].to_s.strip.downcase
    if (user = User.find_by(email_address: normalized))
      raw_token = AccountToken.issue!(user: user, purpose: "password_reset")
      AccountMailer.password_reset(user, raw_token).deliver_now
    end
    redirect_to new_session_path, notice: GENERIC_RESET_NOTICE
  end

  def edit
    @token = params[:token].to_s
    digest = AccountToken.digest_for(@token)
    token_record = AccountToken.find_by(token_digest: digest, purpose: "password_reset")
    if token_record.nil? || token_record.consumed_at.present? || token_record.expires_at <= Time.current
      redirect_to new_password_reset_path, alert: "This password reset link is invalid, expired, or has already been used."
    end
  end

  def update
    @token = params[:token].to_s
    new_password = params[:password].to_s

    if new_password.length < 8 || new_password.length > 72
      flash.now[:alert] = "Password must be between 8 and 72 characters."
      render :edit, status: :unprocessable_entity
      return
    end

    user = AccountToken.consume!(@token, purpose: "password_reset")
    if user.nil?
      redirect_to new_password_reset_path, alert: "This password reset link is invalid, expired, or has already been used."
      return
    end

    user.update!(password: new_password)
    user.sessions.destroy_all
    user.revoke_all_oauth_credentials!
    terminate_session if authenticated?

    redirect_to new_session_path, notice: "Password updated and active sessions/client tokens revoked. Please sign in."
  end
end
