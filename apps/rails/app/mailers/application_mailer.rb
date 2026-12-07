# frozen_string_literal: true

class ApplicationMailer < ActionMailer::Base
  default from: -> { ENV.fetch("MAILER_FROM", "noreply@wysiwyg.md") }
  layout "mailer"
end
