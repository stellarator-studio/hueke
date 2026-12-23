// What the CLI needs from its platform. main.ts gives it the real file system and streams; tests
// give it files in memory.

import type { Writable } from "node:stream";

export interface CliIO {
  readonly cwd: string;
  version(): string; // of the package
  now(): string; // the time it is, in ISO 8601 with its offset
  readFile(path: string): string; // throws when the file cannot be read
  stdout(text: string): void;
  stderr(text: string): void;
}

/**
 * Writes to a stream until its reader closes it, as `head` does; the rest is dropped (docs/cli.md,
 * "Output"). Any other error of the stream is thrown.
 */
export function writer(stream: Writable): (text: string) => void {
  let closed = false;
  stream.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code !== "EPIPE") throw e;
    closed = true;
  });
  return (text) => {
    if (!closed) stream.write(text);
  };
}

/** A mistake on the command line; reported with exit status 2. */
export class UsageError extends Error {}
