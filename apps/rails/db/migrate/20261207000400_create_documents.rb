# frozen_string_literal: true

class CreateDocuments < ActiveRecord::Migration[8.1]
  def change
    create_table :documents, id: :uuid do |t|
      t.references :user, null: false, type: :uuid, foreign_key: { on_delete: :cascade }
      t.string :title, null: false, limit: 200
      t.text :markdown, null: false, default: ""
      t.bigint :revision, null: false, default: 1
      t.timestamps
    end

    add_index :documents, [:user_id, :updated_at, :id],
      order: { updated_at: :desc, id: :desc },
      name: "index_documents_on_user_updated_at_and_id_desc"

    add_check_constraint :documents, "char_length(btrim(title)) > 0 AND char_length(title) <= 200",
      name: "documents_title_nonblank_and_max_200"
    add_check_constraint :documents, "octet_length(markdown) <= 262144",
      name: "documents_markdown_max_256_kib"
    add_check_constraint :documents, "revision >= 1",
      name: "documents_revision_positive"
  end
end
