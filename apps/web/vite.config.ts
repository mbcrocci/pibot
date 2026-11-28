import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";

const serverUrl = process.env.SERVER_URL ?? "http://localhost:8787";

export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    // Leading dot matches the domain and all subdomains (ngrok tunnels).
    allowedHosts: [".ngrok-free.app"],
    // The pi-durable backend (apps/server) owns everything under /api.
    proxy: {
      "/api": serverUrl,
    },
  },
});
