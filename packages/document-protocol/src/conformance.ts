import { DocumentProtocolError } from "./errors.js";
import {
  MAX_MARKDOWN_BYTES,
  type DocumentAdapter,
  type DocumentErrorCode,
  type MarkdownDocument
} from "./types.js";
import { validateMarkdownDocument } from "./validate.js";

export interface ConformanceDocumentSeed {
  id?: string;
  title: string;
  markdown: string;
}

export interface ConformanceFixtureContext {
  adapter: DocumentAdapter;
  seeded: MarkdownDocument;
  /**
   * An ID guaranteed not to exist (or belonging to a different unauthorized principal)
   * so `not_found` non-enumeration semantics can be verified.
   */
  missingId?: string;
  /**
   * Optional hook simulating a concurrent write outside this adapter instance.
   */
  advanceExternally?: (id: string, nextMarkdown: string) => Promise<MarkdownDocument>;
  cleanup?: () => Promise<void> | void;
}

export interface DocumentAdapterConformanceHarness {
  createFixture(seed: ConformanceDocumentSeed): Promise<ConformanceFixtureContext>;
  /**
   * Override only if the target backend configures a custom byte cap; defaults to 262,144 (256 KiB).
   */
  maxMarkdownBytes?: number;
}

export interface ConformanceTestCase {
  name: string;
  run: () => Promise<void>;
}

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`DocumentAdapter conformance failure: ${message}`);
  }
}

async function expectProtocolError(
  operation: () => Promise<unknown>,
  expectedCode: DocumentErrorCode,
  label: string
): Promise<DocumentProtocolError> {
  let caught: unknown;
  try {
    await operation();
  } catch (err) {
    caught = err;
  }
  assertCondition(caught !== undefined, `${label}: expected error "${expectedCode}", but promise resolved`);
  assertCondition(
    caught instanceof DocumentProtocolError,
    `${label}: expected DocumentProtocolError instance, got ${caught instanceof Error ? caught.constructor.name : typeof caught} (${String(caught)})`
  );
  assertCondition(
    caught.code === expectedCode,
    `${label}: expected error code "${expectedCode}", got "${caught.code}" (${caught.message})`
  );
  return caught;
}

export function getDocumentAdapterConformanceCases(
  harness: DocumentAdapterConformanceHarness
): ConformanceTestCase[] {
  const maxBytes = harness.maxMarkdownBytes ?? MAX_MARKDOWN_BYTES;

  const withFixture = async (
    seed: ConformanceDocumentSeed,
    fn: (ctx: ConformanceFixtureContext) => Promise<void>
  ): Promise<void> => {
    const ctx = await harness.createFixture(seed);
    try {
      await fn(ctx);
    } finally {
      await ctx.cleanup?.();
    }
  };

  return [
    {
      name: "conforms to MarkdownDocument v1 schema on load without leaking extra backend fields",
      run: () =>
        withFixture(
          { title: "Conformance Spec", markdown: "# Initial\n\nBody text.\n" },
          async ({ adapter, seeded }) => {
            const loaded = await adapter.load(seeded.id);
            const validated = validateMarkdownDocument(loaded, { maxMarkdownBytes: maxBytes });
            assertCondition(validated.id === seeded.id, `expected id "${seeded.id}", got "${validated.id}"`);
            assertCondition(
              validated.title === "Conformance Spec",
              `expected title "Conformance Spec", got "${validated.title}"`
            );
            assertCondition(
              validated.markdown === "# Initial\n\nBody text.\n",
              "loaded markdown did not match seeded markdown"
            );
            assertCondition(validated.revision >= 1, "initial revision must be >= 1");
          }
        )
    },
    {
      name: "preserves exact UTF-8, CRLF, Setext, front-matter, and raw HTML bytes across save and load",
      run: () =>
        withFixture(
          { title: "Byte Fidelity 🧪", markdown: "start" },
          async ({ adapter, seeded }) => {
            const complexMarkdown = [
              "---",
              "title: Preserved Front Matter",
              "---",
              "",
              "Setext Heading 日本語 🚀",
              "=======================",
              "",
              "- [x] Task item with CRLF\r\n- [ ] Second item\r\n",
              "<div class=\"custom\">Raw HTML passthrough</div>",
              ""
            ].join("\n");

            const saved = await adapter.save({
              id: seeded.id,
              markdown: complexMarkdown,
              expected_revision: seeded.revision
            });
            validateMarkdownDocument(saved, { maxMarkdownBytes: maxBytes });
            assertCondition(
              saved.markdown === complexMarkdown,
              "save response modified canonical Markdown bytes"
            );

            const reloaded = await adapter.load(seeded.id);
            assertCondition(
              reloaded.markdown === complexMarkdown,
              "reloaded document modified canonical Markdown bytes"
            );
          }
        )
    },
    {
      name: "increments revision monotonically by +1 on content-changing saves",
      run: () =>
        withFixture(
          { title: "Revision Monotonicity", markdown: "v1" },
          async ({ adapter, seeded }) => {
            const r1 = seeded.revision;
            const afterFirst = await adapter.save({
              id: seeded.id,
              markdown: "v2",
              expected_revision: r1
            });
            assertCondition(
              afterFirst.revision === r1 + 1,
              `expected revision ${r1 + 1}, got ${afterFirst.revision}`
            );

            const afterSecond = await adapter.save({
              id: seeded.id,
              markdown: "v3",
              expected_revision: afterFirst.revision
            });
            assertCondition(
              afterSecond.revision === r1 + 2,
              `expected revision ${r1 + 2}, got ${afterSecond.revision}`
            );
          }
        )
    },
    {
      name: "treats save with unchanged markdown at current expected_revision as an idempotent no-op",
      run: () =>
        withFixture(
          { title: "No-op Save", markdown: "# Unchanged\n" },
          async ({ adapter, seeded }) => {
            const noopSaved = await adapter.save({
              id: seeded.id,
              markdown: "# Unchanged\n",
              expected_revision: seeded.revision
            });
            validateMarkdownDocument(noopSaved, { maxMarkdownBytes: maxBytes });
            assertCondition(
              noopSaved.revision === seeded.revision,
              `no-op save must not increment revision (expected ${seeded.revision}, got ${noopSaved.revision})`
            );
          }
        )
    },
    {
      name: "rejects stale expected_revision with conflict and currentRevision even when markdown matches",
      run: () =>
        withFixture(
          { title: "Conflict Semantics", markdown: "rev-1" },
          async ({ adapter, seeded, advanceExternally }) => {
            const updated = advanceExternally
              ? await advanceExternally(seeded.id, "rev-2")
              : await adapter.save({
                  id: seeded.id,
                  markdown: "rev-2",
                  expected_revision: seeded.revision
                });

            // Stale write with different content
            const diffErr = await expectProtocolError(
              () =>
                adapter.save({
                  id: seeded.id,
                  markdown: "stale-overwrite",
                  expected_revision: seeded.revision
                }),
              "conflict",
              "stale save with different content"
            );
            assertCondition(
              diffErr.currentRevision === updated.revision,
              `expected conflict currentRevision ${updated.revision}, got ${String(diffErr.currentRevision)}`
            );

            // Stale write with IDENTICAL content must still fail with conflict per v1 protocol
            const sameTextErr = await expectProtocolError(
              () =>
                adapter.save({
                  id: seeded.id,
                  markdown: "rev-2",
                  expected_revision: seeded.revision
                }),
              "conflict",
              "stale save with identical content"
            );
            assertCondition(
              sameTextErr.currentRevision === updated.revision,
              `expected conflict currentRevision ${updated.revision} on identical-text stale save`
            );
          }
        )
    },
    {
      name: "returns indistinguishable not_found without leaking currentRevision for missing or unauthorized IDs",
      run: () =>
        withFixture(
          { title: "Isolation Check", markdown: "secret" },
          async ({ adapter, missingId }) => {
            const targetMissingId = missingId ?? "00000000-0000-4000-8000-000000000099";

            const loadErr = await expectProtocolError(
              () => adapter.load(targetMissingId),
              "not_found",
              "load missing/unauthorized id"
            );
            assertCondition(
              loadErr.currentRevision === undefined,
              "not_found on load must never leak currentRevision"
            );

            const saveErr = await expectProtocolError(
              () =>
                adapter.save({
                  id: targetMissingId,
                  markdown: "probe",
                  expected_revision: 1
                }),
              "not_found",
              "save missing/unauthorized id"
            );
            assertCondition(
              saveErr.currentRevision === undefined,
              "not_found on save must never leak currentRevision"
            );
          }
        )
    },
    {
      name: "rejects oversized markdown payloads above maxMarkdownBytes with too_large",
      run: () =>
        withFixture(
          { title: "Size Limit Check", markdown: "small" },
          async ({ adapter, seeded }) => {
            const oversized = "a".repeat(maxBytes + 1);
            await expectProtocolError(
              () =>
                adapter.save({
                  id: seeded.id,
                  markdown: oversized,
                  expected_revision: seeded.revision
                }),
              "too_large",
              "oversized markdown save"
            );
          }
        )
    },
    {
      name: "rejects malformed empty document IDs and non-positive expected_revision with invalid_input",
      run: () =>
        withFixture(
          { title: "Input Validation Check", markdown: "valid" },
          async ({ adapter, seeded }) => {
            await expectProtocolError(() => adapter.load(""), "invalid_input", "empty id on load");
            await expectProtocolError(
              () =>
                adapter.save({
                  id: seeded.id,
                  markdown: "next",
                  expected_revision: 0
                }),
              "invalid_input",
              "zero expected_revision on save"
            );
          }
        )
    }
  ];
}

export async function runDocumentAdapterConformanceSuite(
  harness: DocumentAdapterConformanceHarness
): Promise<{ passed: number; names: string[] }> {
  const cases = getDocumentAdapterConformanceCases(harness);
  const names: string[] = [];
  for (const testCase of cases) {
    await testCase.run();
    names.push(testCase.name);
  }
  return { passed: names.length, names };
}

export function registerDocumentAdapterConformanceTests(
  registerTest: (name: string, fn: () => Promise<void>) => void,
  harness: DocumentAdapterConformanceHarness
): void {
  for (const testCase of getDocumentAdapterConformanceCases(harness)) {
    registerTest(testCase.name, testCase.run);
  }
}
