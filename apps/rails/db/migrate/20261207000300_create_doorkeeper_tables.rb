# frozen_string_literal: true

class CreateDoorkeeperTables < ActiveRecord::Migration[8.1]
  def change
    create_table :oauth_applications, id: :uuid do |t|
      t.string  :name,         null: false
      t.string  :uid,          null: false
      t.string  :secret
      t.text    :redirect_uri, null: false
      t.string  :scopes,       null: false, default: ""
      t.boolean :confidential, null: false, default: false
      t.string  :registration_source, null: false, default: "preregistered", limit: 32
      t.datetime :cimd_fetched_at
      t.timestamps             null: false
    end

    add_index :oauth_applications, :uid, unique: true

    create_table :oauth_access_grants, id: :uuid do |t|
      t.references :resource_owner,  null: false, type: :uuid, foreign_key: { to_table: :users, on_delete: :cascade }
      t.references :application,     null: false, type: :uuid, foreign_key: { to_table: :oauth_applications, on_delete: :cascade }
      t.string   :token,             null: false
      t.integer  :expires_in,        null: false
      t.text     :redirect_uri,      null: false
      t.string   :scopes,            null: false, default: ""
      t.datetime :created_at,        null: false
      t.datetime :revoked_at
      t.string   :code_challenge
      t.string   :code_challenge_method
      t.string   :resource
    end

    add_index :oauth_access_grants, :token, unique: true

    create_table :oauth_access_tokens, id: :uuid do |t|
      t.references :resource_owner,  type: :uuid, index: true, foreign_key: { to_table: :users, on_delete: :cascade }
      t.references :application,     null: false, type: :uuid, foreign_key: { to_table: :oauth_applications, on_delete: :cascade }
      t.string   :token,             null: false
      t.string   :refresh_token
      t.integer  :expires_in
      t.string   :scopes
      t.datetime :created_at,        null: false
      t.datetime :revoked_at
      t.string   :resource
    end

    add_index :oauth_access_tokens, :token, unique: true
    add_index :oauth_access_tokens, :refresh_token, unique: true
  end
end
