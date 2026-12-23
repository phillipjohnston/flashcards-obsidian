import typescript from "@rollup/plugin-typescript";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";

// The inline source map is larger than the code, so only `npm run dev` gets it.
const sourceMap = !!process.env.ROLLUP_WATCH;

export default {
  input: "main.ts",
  output: {
    file: "main.js",
    sourcemap: sourceMap ? "inline" : false,
    format: "cjs",
    exports: "default",
  },
  external: ["obsidian"],
  plugins: [
    typescript({ sourceMap, inlineSources: sourceMap }),
    nodeResolve({ browser: true }),
    commonjs(),
  ],
};
