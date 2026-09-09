import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  // Both module systems, so the package works from ESM imports and from
  // require() without a wrapper.
  format: ["esm", "cjs"],
  outExtension: ({ format }) => ({ js: format === "cjs" ? ".cjs" : ".js" }),
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  target: "es2022",
});
