# Contributing to @ai-for-dev/providers

This package adds two [Pi](https://pi.dev) providers for the AI4Dev course models:
ILAAS (`ia4dev-ilaas`) and IA4Dev (`ia4dev-gricad`). The model list is read from the
servers; everything a model needs that the servers do not say is measured by hand and
kept in one table.

## Requirements

- Node.js 24 (or any Node ≥ 23.6: this package ships TypeScript that Node erases at
  load time — there is no build step, so a Node that cannot strip types cannot run it);
- npm, which ships with Node;
- [Pixi](https://pixi.sh), optional but recommended: it pins Node 24 and gives the
  commands below a single entry point.

No API key is needed to develop: the test suite is offline by construction, with a
fake `pi` and a stubbed `fetch` standing in for Pi and the model servers.

## Setting up

With pixi:

```bash
pixi install        # creates the environments: default (Node 24) and lint (+pre-commit)
pixi run install    # installs the npm dependencies (npm ci)
pixi run check      # typecheck + tests, the same two checks CI runs
```

`pixi shell` gives you a shell with the environment active if you prefer to run the
plain `npm` commands. Without pixi, the equivalent is:

```bash
npm ci
npm run typecheck   # strict tsc --noEmit
npm test            # node --test over test/*.test.ts, offline
```

### Pre-commit hooks (recommended)

The same checks can run at commit time, so a bad commit never has to travel.
`pre-commit` ships with the `lint` environment, so once `pixi install` has
run:

```bash
pixi run -e lint pre-commit install --hook-type pre-commit --hook-type commit-msg
```

`check` is the same command CI runs. `commit-title` pre-checks the title
locally; the `lint pr` job remains the final authority. The installed hooks
call the `lint` environment's python directly, so they work from any shell as
long as the environment exists. To run the hooks on demand without committing:
`pixi run -e lint pre-commit run --all-files`.

## Project layout

| Path | Role |
|---|---|
| `extensions/index.ts` | The `ENDPOINTS` table, the model tuning, and the provider registration |
| `scripts/export-models.ts` | Writes the two providers as a `models.json` for tools that load no extension |
| `test/` | The offline test suite |
| `.github/workflows/` | CI (`ci.yml`), PR title lint, `release-please`, `publish` |

## Adding or changing a model

All model knowledge lives in the `ENDPOINTS` table in `extensions/index.ts`, one entry
per server. Each model entry may set:

- `contextWindow`, `maxTokens`, `vision`: what was measured on the server;
- `thinking`: how the model handles reasoning —
  - `"toggle"`: only `enable_thinking` switches it on and off;
  - `"always"`: it always reasons and ignores the switch;
  - `"none"`: no reasoning, and any reasoning parameter makes the server fail;
  - `{ low, medium, high }`: the exact strings the chat template accepts for each of
    Pi's effort levels (each model has its own vocabulary);
- `hidden: true`: listed by the server but unusable for the course; it is filtered out
  of the model list and of the `models.json` export.

Rules that keep the two faces of the table (the extension and the export) consistent:

- A model that is not hidden must have a `contextWindow`; the export refuses to write
  a file with a value nobody measured.
- The export reads only the table and never calls a server, so a given version of the
  package always writes the same `models.json`. Keep it that way.
- Add or extend the tests in `test/` for the behaviour you change: the suite is the
  only place these servers are exercised in development.

## Pull requests

- Pull requests are **squashed**, so the pull request title becomes the commit title on
  `main` — and Release Please reads exactly those titles to build the changelog.
- The title must be a **conventional commit**; the `lint pr` check enforces it,
  and the `commit-title` pre-commit hook pre-checks it locally. The accepted
  types are `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`,
  `style` and `test`: `feat` and `fix` move the version number, the rest only
  land in the changelog.
- The `ci` check runs `pixi run check` — `npm ci`, the typecheck and the tests;
  both must pass.

A title looks like `feat: add GLM 5.3 on ILAAS`.

## Code style

- TypeScript is strict, with `noUncheckedIndexedAccess`, `noImplicitOverride`,
  `noFallthroughCasesInSwitch` and `verbatimModuleSyntax`.
- `erasableSyntaxOnly` forbids `enum`, `namespace` and parameter properties: Node erases
  the types, it does not compile them, so anything needing a real build step cannot run.
- Match the surrounding code: tabs in the `.ts` files, two spaces in the JSON.

## Releasing and publishing (maintainers)

The release takes two runs of the `release-please` workflow, which starts by hand and
never on a merge:

1. Run `release-please`. It opens a pull request with the changelog and the new
   version, computed from the conventional commits landed since the last tag.
2. Merge that pull request, then run `release-please` a second time. The second run
   writes the tag and the GitHub release.
3. The release event triggers `publish.yml`, which checks out the tag, re-runs the
   checks, and uploads the tarball with `npm stage publish`. No npm token is involved:
   the workflow authenticates to npm with the OIDC identity GitHub gives it
   (trusted publishing), and the provenance attestation comes with it.
4. The publish is **staged, not direct**: npm asks for proof of presence on a write to
   this package, and a workflow has no second factor to offer. Approve the version from
   a machine that can answer for a person: `npm stage list`, then
   `npm stage approve <id>`. Nothing is installable until that is done.

A failed publish can be redone without a new release: `publish` also runs on
`workflow_dispatch`, with the tag as input.

The repository needs the `RELEASE_PLEASE` secret (a GitHub token that can write
contents and pull requests), and npm must declare this repository and `publish.yml` as
the trusted publisher of `@ai-for-dev/providers`.
