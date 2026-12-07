import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function renameToVersionedEditorHtml(): Plugin {
  return {
    name: "rename-to-editor-v1-html",
    closeBundle() {
      const distDir = path.resolve(__dirname, "dist");
      const src = path.join(distDir, "index.html");
      const dest = path.join(distDir, "editor-v1.html");
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, dest);
      }
    }
  };
}

export default defineConfig({
  root: __dirname,
  plugins: [viteSingleFile(), renameToVersionedEditorHtml()],
  build: {
    target: "es2023",
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false
  }
});
