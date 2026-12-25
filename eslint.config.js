import js from "@eslint/js";
import tseslint from "typescript-eslint";

const NO_IO = {
  group: ["node:*", "fs", "path", "os", "child_process"],
  message: "Core does no I/O.",
};
/** Temporal is only where a local time meets a time zone (CLAUDE.md, "Code conventions"). */
const NO_TEMPORAL = {
  group: ["temporal-polyfill"],
  message: "Only srcs/data/time/time.ts uses Temporal; work with dates by day numbers.",
};
const TIME_ZONES = "srcs/data/time/time.ts";
/** Each layer of the data core, with the layers it must not import. */
const DATA_LAYERS = {
  values: ["time", "source", "raw", "model"],
  time: ["values", "source", "raw", "model"],
  source: ["raw", "model"],
  raw: ["model"],
  model: [],
};
/** The modules of Core above the data core, with those each must not import. */
const MODULES = {
  engine: ["finance", "io", "cli"],
  finance: ["io", "cli"],
  io: ["engine", "finance", "cli"],
};
const notFrom = (path, message) => ({ regex: `(^|/)${path}`, message });
/** What a file of `module` must not import, besides what no file of Core may. */
const outside = (module) => [
  ...MODULES[module].map((m) => notFrom(`${m}/`, `srcs/${module}/ does not depend on srcs/${m}/.`)),
  notFrom("\\.\\./index\\.js$", "Core does not import its own entry point."),
];

export default tseslint.config(
  { ignores: [".work/", "dist/", "srcs/io/parser/generated/"] },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true } },
    // `const { field, ...rest } = record` drops a field: `field` itself goes unused.
    rules: { "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }] },
  },
  { files: ["*.js"], extends: [tseslint.configs.disableTypeChecked] },
  {
    // Core does no I/O: only the CLI may use Node APIs (docs/architecture.md, "Runtime constraints").
    files: ["srcs/**/*.ts"],
    ignores: ["srcs/cli/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [NO_IO, NO_TEMPORAL] }],
      "no-restricted-globals": ["error", "process", "Buffer"],
    },
  },
  // Directions between modules (docs/architecture.md, "Dependency direction").
  ...Object.keys(MODULES).map((module) => ({
    files: [`srcs/${module}/**/*.ts`],
    rules: {
      "no-restricted-imports": ["error", { patterns: [NO_IO, NO_TEMPORAL, ...outside(module)] }],
    },
  })),
  {
    // Normalization comes before the ledger it builds.
    files: ["srcs/engine/normalize/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            NO_IO,
            NO_TEMPORAL,
            ...outside("engine"),
            notFrom("(hueke\\.js$|query/)", "Normalization uses neither Hueke nor queries."),
          ],
        },
      ],
    },
  },
  {
    files: ["srcs/cli/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            NO_TEMPORAL,
            notFrom("(data|engine|finance|io)/", "The CLI uses Core only through srcs/index.ts."),
          ],
        },
      ],
    },
  },
  // Layers of the data core (docs/architecture.md, "Source layout"): a lower layer never imports
  // a higher one.
  ...Object.entries(DATA_LAYERS).flatMap(([layer, higher]) => {
    const layers = {
      group: ["../../*", ...higher.map((h) => `../${h}/*`)],
      message: `srcs/data/${layer}/ imports only lower layers of the data core.`,
    };
    const files = [`srcs/data/${layer}/**/*.ts`];
    return [
      {
        files,
        ignores: [TIME_ZONES],
        rules: {
          "no-restricted-imports": ["error", { patterns: [NO_IO, NO_TEMPORAL, layers] }],
        },
      },
      ...(layer === "time"
        ? [
            {
              files: [TIME_ZONES],
              rules: { "no-restricted-imports": ["error", { patterns: [NO_IO, layers] }] },
            },
          ]
        : []),
    ];
  }),
);
