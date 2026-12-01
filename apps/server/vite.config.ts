import { defineConfig } from "vite-plus";

const server = { platform: "node", dts: false } as const;

export default defineConfig({
  pack: [
    { ...server, name: "server", entry: ["src/index.ts"] },
    // `vp run build:exe`: every dependency bundled into a standalone executable (Node's single executable
    // applications, embedding the running Node binary), which the desktop app ships and starts.
    {
      ...server,
      name: "exe",
      entry: ["src/exe.ts"],
      outDir: "dist-exe",
      deps: { alwaysBundle: [/./], onlyBundle: false },
      exe: { fileName: "pibot-server", outDir: "build" },
    },
  ],
});
