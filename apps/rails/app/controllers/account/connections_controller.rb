# frozen_string_literal: true

module Account
  class ConnectionsController < ApplicationController
    def index
      active_tokens = current_user.access_tokens
        .includes(:application)
        .where(revoked_at: nil)
        .order(created_at: :desc)

      active_grants = current_user.access_grants
        .includes(:application)
        .where(revoked_at: nil)
        .order(created_at: :desc)

      grouped = {}
      (active_tokens + active_grants).each do |record|
        next unless record.application

        app = record.application
        entry = (grouped[app.id] ||= {
          application: app,
          scopes: Set.new,
          last_authorized_at: record.created_at,
          active_token_count: 0
        })
        record.scopes.to_a.each { |s| entry[:scopes] << s }
        entry[:last_authorized_at] = [entry[:last_authorized_at], record.created_at].max
        entry[:active_token_count] += 1 if record.is_a?(Doorkeeper::AccessToken) && !record.expired?
      end

      @connections = grouped.values.sort_by { |c| -c[:last_authorized_at].to_i }
    end

    def destroy
      app = Doorkeeper::Application.find_by(id: params[:id])
      if app
        current_user.revoke_oauth_application!(app.id)
        redirect_to account_connections_path, notice: "Revoked access for #{app.name}."
      else
        redirect_to account_connections_path, alert: "Connected client not found."
      end
    end
  end
end
