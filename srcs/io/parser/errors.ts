// A fault that drops the block it is in (docs/dsl/lexical.md, "Error recovery").

import type { Code } from "../../data/source/diagnostics.js";

export class BlockError extends Error {
  constructor(
    readonly code: Code,
    message: string,
  ) {
    super(message);
  }
}

/** Throws parse.syntax when an identifier breaks its rule. */
export function identifier(error: string | undefined): void {
  if (error !== undefined) throw new BlockError("parse.syntax", error);
}
