# frozen_string_literal: true

class EmailVerificationsController < ApplicationController
  allow_unauthenticated_access only: :consume

  def notice
    @return_to = params[:return_to]
    if current_user.email_verified?
      redirect_to safe_return_to_path(@return_to), notice: "Your email address is verified."
    end
  end

  def create
    unless current_user.email_verified?
      raw_token = AccountToken.issue!(user: current_user, purpose: "email_verification")
      AccountMailer.email_verification(current_user, raw_token).deliver_now
    end
    redirect_to account_verification_notice_path(return_to: params[:return_to]),
      notice: "A fresh verification link has been sent to your email address."
  end

  def consume
    user = AccountToken.consume!(params[:token], purpose: "email_verification")
    if user
      user.verify_email!
      target = authenticated? ? root_path : new_session_path
      redirect_to target, notice: "Email verified. You can now connect MCP clients."
    else
      redirect_to (authenticated? ? account_verification_notice_path : new_session_path),
        alert: "This verification link is invalid, expired, or has already been used."
    end
  end
end
