# frozen_string_literal: true

require "mcp"

module Mcp
  class ServerFactory
    UI_META = {
      ui: {
        csp: {},
        prefersBorder: true
      }
    }.freeze

    def self.build_server
      capabilities = MCP::Server::Capabilities.new
      capabilities.support_tools
      capabilities.support_resources
      capabilities.support_extensions(MCP::Apps.capability)

      ui_resource = MCP::Apps.ui_resource(
        uri: WysiwygConfig::UI_RESOURCE_URI,
        name: "wysiwyg_markdown_editor_v1",
        title: "wysiwyg.md Visual Markdown Editor",
        description: "Portable single-file visual and source Markdown editor for MCP Apps",
        mime_type: WysiwygConfig::UI_RESOURCE_MIME_TYPE,
        meta: UI_META
      )

      server = MCP::Server.new(
        name: "wysiwyg_md",
        title: "wysiwyg.md",
        version: "0.1.0",
        instructions: "Manage and visually edit private Markdown documents. Call open_document to render the interactive visual editor in MCP Apps hosts. After updating an open document via update_document or rename_document, ask the user to click Refresh in any already-open editor widget or call open_document again.",
        capabilities: capabilities,
        resources: [ui_resource],
        configuration: MCP::Configuration.new(
          validate_tool_call_arguments: true,
          exception_reporter: lambda { |err, _ctx|
            Rails.logger.error("[MCP] #{err.class}: #{err.message}")
          }
        )
      )

      server.resources_read_handler do |params, server_context:|
        unless server_context.auth_info&.scopes&.include?("documents:read")
          raise MCP::Server::OAuth::InsufficientScopeError.new(
            "Token is missing required scopes: documents:read",
            required_scopes: ["documents:read"]
          )
        end

        unless params[:uri] == WysiwygConfig::UI_RESOURCE_URI
          raise MCP::Server::ResourceNotFoundError.new(params[:uri], params)
        end

        html = WysiwygConfig.read_mcp_editor_bundle!
        [
          {
            uri: WysiwygConfig::UI_RESOURCE_URI,
            mimeType: WysiwygConfig::UI_RESOURCE_MIME_TYPE,
            text: html,
            _meta: UI_META
          }
        ]
      end

      register_tools!(server)
      server
    end

    def self.register_tools!(server)
      server.define_tool(
        name: "create_document",
        title: "Create Markdown Document",
        description: "Creates a new private Markdown document starting at revision 1. Does not open the visual editor automatically; call open_document afterwards to launch the UI.",
        input_schema: {
          type: "object",
          additionalProperties: false,
          required: ["title"],
          properties: {
            title: {
              type: "string",
              minLength: 1,
              maxLength: 200,
              description: "Document title (non-blank, max 200 characters)"
            },
            markdown: {
              type: "string",
              description: "Initial UTF-8 Markdown content (default empty, max 256 KiB)"
            }
          }
        },
        annotations: {
          read_only_hint: false,
          destructive_hint: false,
          idempotent_hint: false,
          open_world_hint: false
        }
      ) do |title:, markdown: "", server_context:|
        Mcp::ServerFactory.with_scoped_service(server_context, required_scope: "documents:write") do |svc|
          doc = svc.create(title: title, markdown: markdown)
          MCP::Tool::Response.new(
            [{ type: "text", text: "Created document \"#{doc[:title]}\" (id: #{doc[:id]}, revision: #{doc[:revision]})." }],
            structured_content: { document: doc }
          )
        end
      end

      server.define_tool(
        name: "list_documents",
        title: "List Markdown Documents",
        description: "Lists private Markdown documents for the authenticated account in descending updated_at order without including Markdown bodies.",
        input_schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            limit: {
              type: "integer",
              minimum: 1,
              maximum: 50,
              description: "Page size (default 20, max 50)"
            },
            cursor: {
              type: "string",
              minLength: 1,
              maxLength: 512,
              description: "Opaque pagination cursor from a previous list_documents result"
            }
          }
        },
        annotations: {
          read_only_hint: true,
          destructive_hint: false,
          idempotent_hint: true,
          open_world_hint: false
        }
      ) do |limit: nil, cursor: nil, server_context:|
        Mcp::ServerFactory.with_scoped_service(server_context, required_scope: "documents:read") do |svc|
          result = svc.list(limit: limit, cursor: cursor)
          lines = result[:documents].map do |d|
            "- #{d[:title]} (id: #{d[:id]}, rev: #{d[:revision]}, updated: #{d[:updated_at]})"
          end
          summary_text = if lines.empty?
            "No documents found."
          else
            header = "Found #{lines.size} document(s):"
            cursor_note = result[:next_cursor] ? "\nnext_cursor: #{result[:next_cursor]}" : ""
            "#{header}\n#{lines.join("\n")}#{cursor_note}"
          end

          MCP::Tool::Response.new(
            [{ type: "text", text: summary_text }],
            structured_content: result
          )
        end
      end

      server.define_tool(
        name: "get_document",
        title: "Get Markdown Document",
        description: "Reads a private Markdown document's current content, title, and revision without opening the UI.",
        input_schema: {
          type: "object",
          additionalProperties: false,
          required: ["id"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 255, description: "Document ID" }
          }
        },
        annotations: {
          read_only_hint: true,
          destructive_hint: false,
          idempotent_hint: true,
          open_world_hint: false
        },
        meta: { ui: { visibility: ["model", "app"] } }
      ) do |id:, server_context:|
        Mcp::ServerFactory.with_scoped_service(server_context, required_scope: "documents:read") do |svc|
          doc = svc.get(id: id)
          fallback = "Document: #{doc[:title]}\nID: #{doc[:id]}\nRevision: #{doc[:revision]}\nUpdated: #{doc[:updated_at]}\n\n#{doc[:markdown]}"
          MCP::Tool::Response.new(
            [{ type: "text", text: fallback }],
            structured_content: { document: doc }
          )
        end
      end

      server.define_tool(
        name: "open_document",
        title: "Open Document in Visual Editor",
        description: "Opens a private Markdown document inside the interactive wysiwyg.md visual editor widget.",
        input_schema: {
          type: "object",
          additionalProperties: false,
          required: ["id"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 255, description: "Document ID" }
          }
        },
        annotations: {
          read_only_hint: true,
          destructive_hint: false,
          idempotent_hint: true,
          open_world_hint: false
        },
        meta: MCP::Apps.tool_meta(resource_uri: WysiwygConfig::UI_RESOURCE_URI, legacy: true)
      ) do |id:, server_context:|
        Mcp::ServerFactory.with_scoped_service(server_context, required_scope: "documents:read") do |svc|
          doc = svc.get(id: id)
          fallback = "Opened \"#{doc[:title]}\" (id: #{doc[:id]}, revision: #{doc[:revision]}).\n\n#{doc[:markdown]}"
          MCP::Tool::Response.new(
            [{ type: "text", text: fallback }],
            structured_content: { document: doc }
          )
        end
      end

      server.define_tool(
        name: "update_document",
        title: "Update Document Markdown",
        description: "Replaces a document's Markdown content using optimistic concurrency (expected_revision). If an editor widget is already open for this document, tell the user to click Refresh or call open_document to view the updated revision.",
        input_schema: {
          type: "object",
          additionalProperties: false,
          required: ["id", "markdown", "expected_revision"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 255 },
            markdown: { type: "string", description: "Complete updated UTF-8 Markdown content (max 256 KiB)" },
            expected_revision: { type: "integer", minimum: 1, description: "Current revision number expected by caller" }
          }
        },
        annotations: {
          read_only_hint: false,
          destructive_hint: false,
          idempotent_hint: false,
          open_world_hint: false
        },
        meta: { ui: { visibility: ["model", "app"] } }
      ) do |id:, markdown:, expected_revision:, server_context:|
        Mcp::ServerFactory.with_scoped_service(server_context, required_scope: "documents:write") do |svc|
          doc = svc.update(id: id, markdown: markdown, expected_revision: expected_revision)
          MCP::Tool::Response.new(
            [{
              type: "text",
              text: "Updated \"#{doc[:title]}\" (id: #{doc[:id]}) to revision #{doc[:revision]}. Refresh any open editor widget to load this revision."
            }],
            structured_content: { document: doc }
          )
        end
      end

      server.define_tool(
        name: "rename_document",
        title: "Rename Document",
        description: "Updates a document's title with optimistic concurrency (expected_revision).",
        input_schema: {
          type: "object",
          additionalProperties: false,
          required: ["id", "title", "expected_revision"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 255 },
            title: { type: "string", minLength: 1, maxLength: 200 },
            expected_revision: { type: "integer", minimum: 1 }
          }
        },
        annotations: {
          read_only_hint: false,
          destructive_hint: false,
          idempotent_hint: false,
          open_world_hint: false
        }
      ) do |id:, title:, expected_revision:, server_context:|
        Mcp::ServerFactory.with_scoped_service(server_context, required_scope: "documents:write") do |svc|
          doc = svc.rename(id: id, title: title, expected_revision: expected_revision)
          MCP::Tool::Response.new(
            [{ type: "text", text: "Renamed document #{doc[:id]} to \"#{doc[:title]}\" (revision #{doc[:revision]})." }],
            structured_content: { document: doc }
          )
        end
      end

      server.define_tool(
        name: "delete_document",
        title: "Permanently Delete Document",
        description: "PERMANENTLY and irreversibly deletes a private Markdown document. Requires both expected_revision and confirm: true.",
        input_schema: {
          type: "object",
          additionalProperties: false,
          required: ["id", "expected_revision", "confirm"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 255 },
            expected_revision: { type: "integer", minimum: 1 },
            confirm: {
              type: "boolean",
              description: "Must be set to true to confirm permanent, irreversible deletion"
            }
          }
        },
        annotations: {
          read_only_hint: false,
          destructive_hint: true,
          idempotent_hint: false,
          open_world_hint: false
        }
      ) do |id:, expected_revision:, confirm:, server_context:|
        Mcp::ServerFactory.with_scoped_service(server_context, required_scope: "documents:write") do |svc|
          res = svc.delete(id: id, expected_revision: expected_revision, confirm: confirm)
          MCP::Tool::Response.new(
            [{ type: "text", text: "Permanently deleted document #{res[:id]}." }],
            structured_content: res
          )
        end
      end
    end

    def self.with_scoped_service(server_context, required_scope:)
      auth = server_context.auth_info
      if auth.nil? || auth.subject.blank?
        return domain_error_response("unauthenticated", "Authentication required")
      end

      unless Array(auth.scopes).include?(required_scope)
        return domain_error_response("forbidden", "Token is missing required scope: #{required_scope}")
      end

      user = User.find_by(id: auth.subject)
      if user.nil?
        return domain_error_response("unauthenticated", "Authenticated account not found")
      end

      service = DocumentService.new(user: user)
      yield service
    rescue DocumentService::DomainError => e
      MCP::Tool::Response.new(
        [{ type: "text", text: "#{e.code}: #{e.message}" }],
        error: true,
        structured_content: e.to_structured_h
      )
    rescue ActiveRecord::RecordInvalid => e
      MCP::Tool::Response.new(
        [{ type: "text", text: "invalid_input: #{e.record.errors.full_messages.join(', ')}" }],
        error: true,
        structured_content: {
          error: {
            code: "invalid_input",
            message: e.record.errors.full_messages.join(", ")
          }
        }
      )
    end

    def self.domain_error_response(code, message)
      MCP::Tool::Response.new(
        [{ type: "text", text: "#{code}: #{message}" }],
        error: true,
        structured_content: {
          error: {
            code: code,
            message: message
          }
        }
      )
    end
  end
end
