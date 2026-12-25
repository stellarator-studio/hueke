// The types and the built-in key of metadata (docs/core/metadata.md).

import type { MetadataKey, MetadataType } from "./types.js";

/** Every type, in the order messages list them. */
export const METADATA_TYPES: readonly MetadataType[] = ["date", "number", "file", "url", "choice"];

/** The keys that have a type without a declaration. */
export const BUILTIN_KEYS: readonly MetadataKey[] = [{ key: "document", type: "file", meta: {} }];
