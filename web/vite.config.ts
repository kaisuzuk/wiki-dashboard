import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

const server = "http://127.0.0.1:8765";

export default defineConfig({
  plugins: [preact()],
  build: {
    outDir: "static",
    emptyOutDir: true,
    assetsDir: "assets",
    sourcemap: false,
    target: "es2022",
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: server,
        changeOrigin: true,
        ws: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (req) => req.setHeader("origin", server.replace("127.0.0.1", "localhost")));
          proxy.on("proxyReqWs", (req) => req.setHeader("origin", server.replace("127.0.0.1", "localhost")));
        },
      },
    },
  },
});
