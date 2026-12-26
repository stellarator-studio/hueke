# hueke

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hueke-dark.svg">
    <img src="assets/hueke.svg" alt="Hueke icon" width="128">
  </picture>
</p>

A double-entry bookkeeping command line for plain-text ledgers, in TypeScript. The `hueke` command loads ledgers, checks them and answers queries. The same package exports the library the command is built on, for platforms such as editor plugins and web pages.

The specification is in [docs/](docs/README.md).

## AI agents

The package ships [instructions for AI agents](assets/.agents/hueke/AGENTS.md) that teach an agent, such as Claude Code, to answer questions with the `hueke` command and to write transactions in the ledger's text, checking them with `hueke check`. Copy the folder `assets/.agents/hueke/` (in an installed package, `node_modules/@hueke/hueke/assets/.agents/hueke/`) into the project or vault, and point the agent at its `AGENTS.md`, such as from the project's own `AGENTS.md` or `CLAUDE.md`. The agent needs a shell with `hueke` on the `PATH`, or `npx`.

## Development

### Requirements

- Node 22.12 or later. It is only needed for development, tests and the CLI; Core itself uses no Node API.
- pnpm, at the version pinned in `package.json` (`packageManager`). Corepack, which ships with Node, provides it.

The repository includes a conda environment, `hueke`, that provides Node 22 from conda-forge (`environment.yml`). Using it is optional.

### Setup

```sh
conda env create -f environment.yml   # once; later: conda env update -f environment.yml
conda activate hueke
corepack enable                       # once; puts pnpm on the PATH
pnpm install --frozen-lockfile        # also generates the parser
```

### Scripts

| Script | What it does |
| --- | --- |
| `pnpm generate` | Generates the parser from `srcs/io/parser/Hueke.g4` into `srcs/io/parser/generated/` (not committed) |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm lint` | ESLint |
| `pnpm test` | Vitest |
| `pnpm format` | Prettier, writing changes |
| `pnpm format:check` | Prettier, checking only |
| `pnpm build` | Compiles `srcs/` to `dist/`, with type declarations; `dist/index.js` is the library entry point and `dist/cli/main.js` the `hueke` binary |
| `pnpm check` | Deletes generated files, then runs typecheck, lint, format check and tests. Run it before every commit. |

`typecheck`, `lint` and `test` regenerate the parser first.

### Toolchain

Exact versions are pinned in `package.json`.

| Purpose | Tool | Notes |
| --- | --- | --- |
| Language | TypeScript 6.0, strict | Stays on 6.0 until typescript-eslint supports 7 |
| Tests | Vitest | `tests/**/*.test.ts` |
| Lint | ESLint with typescript-eslint `strictTypeChecked` | Also enforces some rules of [docs/architecture.md](docs/architecture.md): no Node APIs outside the CLI, the directions between modules, and the layers of the data core |
| Format | Prettier, print width 100 | Does not format Markdown |
| Parser | ANTLR grammar with a hand-written lexer | antlr-ng generates the parser without Java; antlr4ng is the runtime |
| Time | temporal-polyfill | IANA time zones and daylight saving time only; calendar arithmetic is Core's own |
| Decimals | Own BigInt rational numbers | Exact, including fractions such as `1000/3` |
