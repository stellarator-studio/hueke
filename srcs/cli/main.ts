#!/usr/bin/env node
// Entry point of the `hueke` command: runs the CLI against the real file system.

import { readFileSync } from "node:fs";
import { writer } from "./io.js";
import { run } from "./run.js";

process.exitCode = run(process.argv.slice(2), {
  cwd: process.cwd(),
  version: () => {
    // The package's root is two levels up, from srcs/cli/ and from dist/cli/ alike.
    const text = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    return (JSON.parse(text) as { version: string }).version;
  },
  now: () => new Date().toISOString(),
  readFile: (path) => readFileSync(path, "utf8"),
  stdout: writer(process.stdout),
  stderr: writer(process.stderr),
});
