# Adding a New Agent Integration

## Development Process

### 1. Read the CLI documentation

Understand installation method, auth env vars, JSON output flags, non-interactive/yolo flags, model selection flags, session resume flags.

### 2. Create agent module with `buildCommand` only

Create `src/agents/<provider>/`:

- `index.ts` — Implement `buildCommand()` returning CLI command and flags. Set `parse()` to `return null`.
  If the CLI can read its whole prompt from stdin, set `capabilities.supportsStdinPrompt: true` and, when
  `options.promptFromStdin` is set, build a command that reads stdin instead of taking `options.prompt`
  (e.g. Claude omits the prompt argument; Codex passes `-`). Background turns then send long prompts
  without hitting Linux's 128 KiB argument limit. Check that the CLI treats stdin exactly like the argument,
  including when resuming a session and for prompts starting with `/`.
- `parser.ts` — Export a `parse<Provider>Line()` function that returns `null`
- `tools.ts` — Export `<PROVIDER>_TOOL_MAPPINGS = {}`

Export from `src/agents/index.ts`.

### 3. Run the script to generate reference JSONL

```bash
DAYTONA_API_KEY=... <PROVIDER>_API_KEY=... npx tsx scripts/generate-jsonl-references.ts <provider>
```

Output: `tests/fixtures/jsonl-reference/<provider>.jsonl`

### 4. Build parser and unit tests

Examine the JSONL to understand event structure.

**Exploration phase (tandem):** Iteratively add parsing logic to `parser.ts` and tests to `tests/parsers.test.ts`. You're discovering the format.

**Hardening phase (test-first):** Write tests first for edge cases (malformed JSON, missing fields, errors).

Update `tools.ts` with tool name mappings.

### 5. Integration tests

Add `tests/integration/<provider>.test.ts`.

```bash
DAYTONA_API_KEY=... <PROVIDER>_API_KEY=... npm test -- tests/integration/<provider>.test.ts
```

### 6. Update documentation

Update `README.md`: provider support table, CLI reference commands, model selection.
