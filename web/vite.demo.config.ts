import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

// デモ：サーバーなしで動く1ファイルの HTML を demo-dist/ に作る
export default defineConfig({
  root: "demo",
  plugins: [preact()],
  build: {
    outDir: "../demo-dist",
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
