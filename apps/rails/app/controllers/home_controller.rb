# frozen_string_literal: true

class HomeController < ApplicationController
  allow_unauthenticated_access only: :index

  def index
    @mcp_endpoint_url = WysiwygConfig.canonical_mcp_resource_url(request)
    if authenticated?
      @documents = current_user.documents.order(updated_at: :desc, id: :desc).limit(20)
      @active_connection_count = current_user.access_tokens
        .where(revoked_at: nil)
        .distinct
        .count(:application_id)
    end
  end
end
