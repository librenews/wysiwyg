# frozen_string_literal: true

class SessionsController < ApplicationController
  allow_unauthenticated_access only: %i[new create]

  GENERIC_LOGIN_ERROR = "Invalid email address or password."

  def new
    @return_to = params[:return_to]
  end

  def create
    @return_to = params[:return_to]
    user = User.authenticate_by(
      email_address: params[:email_address].to_s,
      password: params[:password].to_s
    )

    if user
      start_new_session_for(user)
      redirect_to safe_return_to_path(@return_to), notice: "Signed in."
    else
      flash.now[:alert] = GENERIC_LOGIN_ERROR
      render :new, status: :unprocessable_entity
    end
  end

  def destroy
    terminate_session
    redirect_to new_session_path, notice: "Signed out."
  end
end
