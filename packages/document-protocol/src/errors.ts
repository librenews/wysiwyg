import type { DocumentErrorCode } from "./types.js";

export const DOCUMENT_ERROR_CODES: readonly DocumentErrorCode[] = [
  "not_found",
  "forbidden",
  "conflict",
  "invalid_input",
  "too_large",
  "unauthenticated",
  "unavailable",
  "unknown"
] as const;

export class DocumentProtocolError extends Error {
  readonly code: DocumentErrorCode;
  readonly currentRevision?: number;
  readonly ambiguousOutcome: boolean;

  constructor(options: {
    code: DocumentErrorCode;
    message: string;
    currentRevision?: number;
    ambiguousOutcome?: boolean;
    cause?: unknown;
  }) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "DocumentProtocolError";
    this.code = options.code;
    this.currentRevision = options.currentRevision;
    this.ambiguousOutcome = options.ambiguousOutcome ?? false;
  }
}

export function isDocumentErrorCode(value: unknown): value is DocumentErrorCode {
  return typeof value === "string" && (DOCUMENT_ERROR_CODES as readonly string[]).includes(value);
}

export function normalizeUnknownError(err: unknown): DocumentProtocolError {
  if (err instanceof DocumentProtocolError) {
    return err;
  }
  if (err instanceof Error) {
    const msg = err.message || "Unexpected document operation failure";
    const lower = msg.toLowerCase();
    const isTimeoutOrDisconnect =
      lower.includes("timeout") ||
      lower.includes("timed out") ||
      lower.includes("abort") ||
      lower.includes("network") ||
      lower.includes("connection") ||
      lower.includes("disconnected");
    if (isTimeoutOrDisconnect) {
      return new DocumentProtocolError({
        code: "unavailable",
        message: msg,
        ambiguousOutcome: true,
        cause: err
      });
    }
    if (lower.includes("unauthenticated") || lower.includes("401")) {
      return new DocumentProtocolError({ code: "unauthenticated", message: msg, cause: err });
    }
    if (lower.includes("insufficient_scope") || lower.includes("forbidden") || lower.includes("403")) {
      return new DocumentProtocolError({ code: "forbidden", message: msg, cause: err });
    }
    return new DocumentProtocolError({ code: "unknown", message: msg, cause: err });
  }
  return new DocumentProtocolError({
    code: "unknown",
    message: typeof err === "string" ? err : "Unknown error"
  });
}
