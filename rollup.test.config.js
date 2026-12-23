import path from "node:path";
import typescript from "@rollup/plugin-typescript";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";

// Bundles the sources for the tests, with the Obsidian API replaced by a stub.
const obsidianStub = {
  name: "obsidian-stub",
  resolveId: (id) =>
    id === "obsidian" ? path.resolve("test/obsidian-stub.js") : null,
};

export default {
  input: "test/entry.js",
  output: { file: "test/build/bundle.cjs", format: "cjs", exports: "named" },
  plugins: [
    obsidianStub,
    typescript(),
    nodeResolve({ browser: true }),
    commonjs(),
  ],
};
