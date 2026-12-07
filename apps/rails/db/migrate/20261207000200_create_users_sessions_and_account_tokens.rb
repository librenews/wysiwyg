# frozen_string_literal: true

class CreateUsersSessionsAndAccountTokens < ActiveRecord::Migration[8.1]
  def change
    create_table :users, id: :uuid do |t|
      t.string :email_address, null: false, limit: 320
      t.string :password_digest, null: false
      t.datetime :email_verified_at
      t.timestamps
    end

    add_index :users, "lower(email_address)", unique: true, name: "index_users_on_lower_email_address"

    create_table :sessions, id: :uuid do |t|
      t.references :user, null: false, type: :uuid, foreign_key: { on_delete: :cascade }
      t.string :ip_address
      t.string :user_agent
      t.timestamps
    end

    create_table :account_tokens, id: :uuid do |t|
      t.references :user, null: false, type: :uuid, foreign_key: { on_delete: :cascade }
      t.string :purpose, null: false, limit: 40
      t.string :token_digest, null: false, limit: 64
      t.datetime :expires_at, null: false
      t.datetime :consumed_at
      t.timestamps
    end

    add_index :account_tokens, :token_digest, unique: true
    add_index :account_tokens, [:user_id, :purpose, :consumed_at]
  end
end
