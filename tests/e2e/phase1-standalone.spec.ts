import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const standaloneHtmlPath = path.resolve(__dirname, "../../apps/standalone/dist/index.html");
const standaloneFileUrl = pathToFileURL(standaloneHtmlPath).toString();

test.describe("Phase 1 Standalone Static Browser Demo (offline file:// without Rails or network)", () => {
  test("works completely offline, preserves untouched & unsupported syntax, blocks XSS/external fetches, and handles conflicts", async ({
    page
  }) => {
    const externalRequests: string[] = [];
    const pageErrors: string[] = [];

    page.on("pageerror", (err) => pageErrors.push(err.message));
    await page.route(/^https?:\/\//i, async (route) => {
      externalRequests.push(route.request().url());
      await route.abort();
    });

    await page.goto(standaloneFileUrl);

    // 1. Ephemeral warning banner visible, fullscreen hidden when unsupported
    await expect(page.getByTestId("standalone-ephemeral-warning")).toBeVisible();
    await expect(page.getByTestId("wmd-doc-title")).toHaveText("wysiwyg.md Portable Editor Demo");
    await expect(page.getByTestId("wmd-save-status")).toHaveText("Saved");
    await expect(page.getByTestId("wmd-fullscreen-btn")).toBeHidden();

    // 2. Switch to Setext & reference link fixture and verify exact untouched bytes in Source Mode
    await page.getByTestId("standalone-doc-select").selectOption("demo-setext");
    await expect(page.getByTestId("wmd-doc-title")).toHaveText("Setext & Reference Link Fidelity");
    await page.getByTestId("wmd-tab-source").click();
    const setextSource = await page.getByTestId("wmd-source-textarea").inputValue();
    expect(setextSource).toContain("Preserved Heading\n=================");
    expect(setextSource).toContain("[reference links][spec]");
    await expect(page.getByTestId("wmd-save-status")).toHaveText("Saved");

    // 3. Switch to Front Matter & Raw HTML fixture -> enters Source-Only safeguard automatically
    await page.getByTestId("standalone-doc-select").selectOption("demo-frontmatter");
    await expect(page.getByTestId("wmd-banner")).toBeVisible();
    await expect(page.getByTestId("wmd-banner-text")).toContainText("Source-only safeguard");
    await expect(page.getByTestId("wmd-tab-visual")).toHaveAttribute("aria-disabled", "true");
    const fmSource = await page.getByTestId("wmd-source-textarea").inputValue();
    expect(fmSource).toContain("title: Front Matter Example");
    expect(fmSource).toContain('<div class="notice">');

    // 4. Import malicious Markdown with raw <script>, javascript: link, and external tracking pixel
    await page.getByTestId("standalone-import-btn").click();
    await page.getByTestId("standalone-import-title").fill("Malicious Input Test");
    const maliciousMd = [
      "# Security Check",
      "",
      "<script>window.__xssExecuted = true;</script>",
      "",
      "[Unsafe](javascript:window.__xssExecuted=true)",
      "",
      "![pixel](https://evil.example.test/pixel.png)"
    ].join("\n");
    await page.getByTestId("standalone-import-textarea").fill(maliciousMd);
    await page.getByTestId("standalone-import-confirm").click();

    await expect(page.getByTestId("wmd-doc-title")).toHaveText("Malicious Input Test");
    await expect(page.getByTestId("wmd-tab-visual")).toHaveAttribute("aria-disabled", "true");
    const xssFlag = await page.evaluate(
      () => (window as unknown as { __xssExecuted?: boolean }).__xssExecuted
    );
    expect(xssFlag).toBeUndefined();
    expect(externalRequests).toEqual([]);

    // 5. Switch back to welcome doc in Visual Mode, edit & autosave, then test conflict UX
    await page.getByTestId("standalone-doc-select").selectOption("demo-welcome");
    await page.getByTestId("wmd-tab-visual").click();
    await expect(page.getByTestId("wmd-revision")).toHaveText("Revision 1");

    const proseMirror = page.locator(".ProseMirror");
    await proseMirror.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Extra visual text.");

    // Wait for 600ms standalone autosave -> Revision 2
    await expect(page.getByTestId("wmd-save-status")).toHaveText("Saved", { timeout: 5000 });
    await expect(page.getByTestId("wmd-revision")).toHaveText("Revision 2");

    // Simulate external agent edit (bumps store to revision 3), then make local edit -> conflict!
    await page.getByTestId("standalone-simulate-agent-btn").click();
    await proseMirror.click();
    await page.keyboard.type(" Stale local edit.");
    await expect(page.getByTestId("wmd-save-status")).toHaveText("Revision conflict", {
      timeout: 5000
    });
    await expect(page.getByTestId("wmd-banner-text")).toContainText("server is at revision 3");

    // Reload server version via explicit confirmation dialog
    await page.getByTestId("wmd-conflict-reload").click();
    await expect(page.getByTestId("wmd-confirm-dialog")).toBeVisible();
    await page.getByTestId("wmd-dialog-reload").click();

    await expect(page.getByTestId("wmd-save-status")).toHaveText("Saved");
    await expect(page.getByTestId("wmd-revision")).toHaveText("Revision 3");

    // 6. Theme toggle works without errors
    await page.getByTestId("standalone-theme-select").selectOption("dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
