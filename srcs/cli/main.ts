#!/usr/bin/env node
// Entry point of the `hueke` command: runs the CLI against the real file system.

import { readFileSync } from "node:fs";
import { writer } from "./io.js";
import { run } from "./run.js";

process.exitCode = run(process.argv.slice(2), {
  cwd: process.cwd(),
  readFile: (path) => readFileSync(path, "utf8"),
  stdout: writer(process.stdout),
  stderr: writer(process.stderr),
});
