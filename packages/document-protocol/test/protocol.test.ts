import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import {
  DocumentProtocolError,
  MAX_MARKDOWN_BYTES,
  MAX_TITLE_CHARS,
  normalizeUnknownError,
  parseStructuredToolError,
  utf8ByteLength,
  validateDeleteDocumentResult,
  validateListDocumentsResult,
  validateMarkdownDocument,
  validateSaveDocumentInput,
  validateSingleDocumentResult
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");

const documentSchema = JSON.parse(
  fs.readFileSync(path.join(pkgRoot, "schemas/document-v1.schema.json"), "utf8")
);
const toolsSchema = JSON.parse(
  fs.readFileSync(path.join(pkgRoot, "schemas/tools-v1.schema.json"), "utf8")
);
const fixtures = JSON.parse(
  fs.readFileSync(path.join(pkgRoot, "fixtures/v1-fixtures.json"), "utf8")
);

describe("@wysiwyg-md/document-protocol v1 schemas, fixtures, and CSP-safe validators", () => {
  const ajv = new Ajv2020.default({ allErrors: true, strict: true });
  addFormats.default(ajv);
  const validateDocJsonSchema = ajv.compile(documentSchema);
  ajv.addSchema(toolsSchema);
  const validateToolErrSchema = ajv.getSchema(
    "https://wysiwyg.md/schemas/v1/tools.schema.json#/$defs/ToolError"
  )!;

  it("matches shared v1 operational limits", () => {
    expect(fixtures.limits.max_title_chars).toBe(MAX_TITLE_CHARS);
    expect(fixtures.limits.max_markdown_bytes).toBe(MAX_MARKDOWN_BYTES);
  });

  it("accepts all valid shared fixtures in both JSON Schema and runtime validator", () => {
    for (const entry of fixtures.valid_documents) {
      expect(validateDocJsonSchema(entry.document), entry.name).toBe(true);
      const parsed = validateMarkdownDocument(entry.document);
      expect(parsed).toEqual(entry.document);
    }
  });

  it("rejects all invalid shared fixtures in both JSON Schema and runtime validator", () => {
    for (const entry of fixtures.invalid_documents) {
      expect(validateDocJsonSchema(entry.document), entry.name).toBe(false);
      expect(() => validateMarkdownDocument(entry.document)).toThrow(DocumentProtocolError);
    }
  });

  it("validates shared tool error fixtures against schema and parser", () => {
    for (const entry of fixtures.tool_error_examples) {
      expect(validateToolErrSchema(entry.payload), entry.name).toBe(true);
      const parsed = parseStructuredToolError(entry.payload);
      expect(parsed).toBeInstanceOf(DocumentProtocolError);
      expect(parsed?.code).toBe(entry.payload.error.code);
    }
  });

  it("enforces 256 KiB UTF-8 byte cap (not UTF-16 character length)", () => {
    // 4-byte emoji: 65,536 copies = exactly 262,144 UTF-8 bytes
    const exactEmoji = "🚀".repeat(65_536);
    expect(utf8ByteLength(exactEmoji)).toBe(262_144);
    expect(() =>
      validateSaveDocumentInput({
        id: "doc-1",
        markdown: exactEmoji,
        expected_revision: 1
      })
    ).not.toThrow();

    const overByOneEmoji = exactEmoji + "a";
    expect(utf8ByteLength(overByOneEmoji)).toBe(262_145);
    try {
      validateSaveDocumentInput({
        id: "doc-1",
        markdown: overByOneEmoji,
        expected_revision: 1
      });
      expect.unreachable("Should have thrown too_large");
    } catch (err) {
      expect(err).toBeInstanceOf(DocumentProtocolError);
      expect((err as DocumentProtocolError).code).toBe("too_large");
    }
  });

  it("detects mismatched document IDs in single and delete results", () => {
    const validDoc = fixtures.valid_documents[0].document;
    expect(() => validateSingleDocumentResult({ document: validDoc }, "wrong-id")).toThrow(
      /Mismatched document ID/
    );
    expect(() =>
      validateDeleteDocumentResult({ id: validDoc.id, deleted: true }, "wrong-id")
    ).toThrow(/Mismatched deleted document ID/);
  });

  it("validates list_documents structured results and rejects extra fields", () => {
    const validDoc = fixtures.valid_documents[0].document;
    const summary = {
      id: validDoc.id,
      title: validDoc.title,
      revision: validDoc.revision,
      updated_at: validDoc.updated_at
    };
    expect(
      validateListDocumentsResult({
        documents: [summary],
        next_cursor: null
      })
    ).toEqual({ documents: [summary], next_cursor: null });

    expect(() =>
      validateListDocumentsResult({
        documents: [{ ...summary, markdown: "should not be in list" }],
        next_cursor: null
      })
    ).toThrow(DocumentProtocolError);
  });

  it("marks timeout and network errors as ambiguousOutcome for reconciliation", () => {
    const err = normalizeUnknownError(new Error("Request timed out waiting for host"));
    expect(err.code).toBe("unavailable");
    expect(err.ambiguousOutcome).toBe(true);
  });
});
