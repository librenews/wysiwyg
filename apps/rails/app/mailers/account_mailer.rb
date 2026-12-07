# frozen_string_literal: true

class AccountMailer < ApplicationMailer
  def email_verification(user, raw_token)
    @user = user
    @verification_url = consume_email_verification_url(token: raw_token)
    mail to: user.email_address, subject: "Verify your wysiwyg.md account"
  end

  def password_reset(user, raw_token)
    @user = user
    @reset_url = edit_password_reset_url(raw_token)
    mail to: user.email_address, subject: "Reset your wysiwyg.md password"
  end
end
