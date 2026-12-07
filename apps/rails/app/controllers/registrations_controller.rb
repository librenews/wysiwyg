# frozen_string_literal: true

class RegistrationsController < ApplicationController
  allow_unauthenticated_access only: %i[new create]

  def new
    redirect_to root_path if authenticated?
    @user = User.new
    @return_to = params[:return_to]
  end

  def create
    @user = User.new(registration_params)
    @return_to = params[:return_to]

    if @user.save
      raw_token = AccountToken.issue!(user: @user, purpose: "email_verification")
      AccountMailer.email_verification(@user, raw_token).deliver_now
      start_new_session_for(@user)
      redirect_to account_verification_notice_path(return_to: @return_to),
        notice: "Account created. Please check your email to verify your address."
    else
      render :new, status: :unprocessable_entity
    end
  end

  private

  def registration_params
    params.require(:user).permit(:email_address, :password)
  end
end
