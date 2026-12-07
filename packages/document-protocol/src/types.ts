export const PROTOCOL_VERSION = "1.0.0" as const;
export const UI_RESOURCE_URI = "ui://wysiwyg/editor-v1.html" as const;
export const UI_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app" as const;

export const MAX_TITLE_CHARS = 200;
export const MAX_MARKDOWN_BYTES = 256 * 1024; // 262,144 UTF-8 bytes
export const DEFAULT_LIST_LIMIT = 20;
export const MAX_LIST_LIMIT = 50;

export interface MarkdownDocument {
  id: string;
  title: string;
  markdown: string;
  revision: number;
  updated_at: string;
}

export interface DocumentSummary {
  id: string;
  title: string;
  revision: number;
  updated_at: string;
}

export interface SaveDocumentInput {
  id: string;
  markdown: string;
  expected_revision: number;
}

export interface DocumentAdapter {
  load(id: string): Promise<MarkdownDocument>;
  save(input: SaveDocumentInput): Promise<MarkdownDocument>;
}

export type DocumentErrorCode =
  | "not_found"
  | "forbidden"
  | "conflict"
  | "invalid_input"
  | "too_large"
  | "unauthenticated"
  | "unavailable"
  | "unknown";

export interface StructuredToolErrorPayload {
  error: {
    code: DocumentErrorCode;
    message: string;
    current_revision?: number;
  };
}

export interface SingleDocumentToolResult {
  document: MarkdownDocument;
}

export interface ListDocumentsToolResult {
  documents: DocumentSummary[];
  next_cursor: string | null;
}

export interface DeleteDocumentToolResult {
  id: string;
  deleted: true;
}
