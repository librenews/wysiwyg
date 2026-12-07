# frozen_string_literal: true

class HealthController < ActionController::API
  def show
    ActiveRecord::Base.connection.execute("SELECT 1")
    render json: { status: "ok", database: "ok" }, status: :ok
  rescue StandardError
    render json: { status: "unavailable", database: "unavailable" }, status: :service_unavailable
  end
end
