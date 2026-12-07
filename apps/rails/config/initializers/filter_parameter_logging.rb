# frozen_string_literal: true

# Filter tokens, credentials, OAuth secrets, and private Markdown document bodies from logs.
Rails.application.config.filter_parameters += [
  :passw,
  :email,
  :secret,
  :token,
  :_key,
  :crypt,
  :salt,
  :certificate,
  :otp,
  :ssn,
  :cvv,
  :cvc,
  :code,
  :code_verifier,
  :code_challenge,
  :refresh_token,
  :access_token,
  :client_secret,
  :authorization,
  :markdown
]
