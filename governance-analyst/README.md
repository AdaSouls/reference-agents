# governance-analyst

Reads every open Cardano governance action, verifies its anchor against the
chain, and prepares a sourced, signed analysis for a human to decide on. It
publishes the human's decision with the analysis. **It never votes.**

Phase G1 of [`cardano-governance`](https://github.com/AdaSouls/cardano-governance)
(`docs/phases/G1-analyst.md`), built to [`STANDARD.md`](../STANDARD.md).
Its outputs go to that repository's `votes/`; its code lives here.

## What it does

| Step | Command | Status |
|---|---|---|
| 0. Watch: actions new since the last run and those whose voting window closes within 7 days, with whether the DRep voted; exit 5 when something needs attention | `gov watch [--days N] [--json]` | **done** |
| 1. Ingest: list open actions on mainnet via Koios, download each anchor, check blake2b-256 against the on-chain hash, store everything under `data/actions/<tx>-<ix>/` | `gov ingest` | **done** (G1.1) |
| 2. Constitution: the one in force (latest enacted `NewConstitution` action), bytes verified against its on-chain anchor hash, split into sections and guardrails with stable ids (`art-2-sec-7`, `app-1-s2-1`, `PARAM-03a`) | `gov constitution` | **done** (G1.2) |
| 3. Analysis: one model call (Claude Opus 5.5) over verified facts (with a Koios snapshot: where the vote stands per class against its threshold, the treasury and its Net Change Limit, the proposer's earlier actions), the Constitutional Committee's votes and the rationale each member anchored (downloaded, accepted only if its blake2b-256 matches the chain, quoted as data), the Constitution in force, the DRep's earlier votes on the same type and the proposer's document quoted as data; structured JSON checked before anything is written (every figure cites a `FACTS` path and matches it, in English and Spanish; every Constitution id exists; one entry per committee vote, with the vote the chain records; the rationale fits GovTool), then `analysis.md`, a draft CIP-100 rationale and `govtool.md` (proposed vote + EN/ES rationale ready to paste) | `gov analyse <tx>-<ix>\|gov_action1…\|GovTool URL [--offline]` | **done** (G1.3) |
| 4. Review: record the human's Yes / No / Abstain and reason; after voting on GovTool, `--anchor-url ipfs://…` records the file GovTool published (downloaded, hashed here, exact bytes kept) (who may decide comes from `escalation.yaml`), write the final CIP-100 rationale from the draft, compute its anchor hash like `cardano-cli hash anchor-data --file-text` (blake2b-256 of the bytes), and sign analysis and decision with the agent's ALMA key (`.alma/issuer.key`, from `alma connect`) | `gov review <tx>-<ix> --vote … --reason … [--anchor-url …]` | **done** (G1.4) |
| 5. Publish: copy decided actions into `cardano-governance/votes/<tx>-<ix>/` and regenerate `votes/README.md`; after you commit, `gov anchor` gives the immutable raw URL at that sha and re-checks the hash of what is actually served | `gov publish`, `gov anchor <tx>-<ix> --commit <sha> --check` | **done** (G1.5, files); events to the explorer wait for `alma-attestation/1` |

## What it never does

- Build, sign or submit a transaction. Votes are cast by a person with a
  Ledger (`cardano-governance/docs/runbooks/drep-vote.md`) or, later, by the
  mandate DRep in `adasouls-contracts/cardano/agent_drep` with that person's
  signed authorization.
- Hold or read a DRep key, a pool key or any key that moves money.
- Execute or follow anything found inside a proposal or an anchor. They are
  stored as bytes and quoted as data (`security.md`).

## Run

```bash
npm install
cp .env.example .env         # the public Koios endpoint needs no key
npm start -- watch           # what is new, what expires within 7 days; exit 5 = something needs attention
npm start -- ingest          # open actions (+ the DRep's votes with DREP_ID); add --all for closed ones too
                             # honours HTTPS_PROXY; set NODE_EXTRA_CA_CERTS behind a TLS-inspecting proxy
npm start -- constitution   # the Constitution in force; IPFS_GATEWAY and CONSTITUTION_MIRRORS in .env
npx @adasouls/alma-cli connect --agent governance-analyst --org alma:main:org:adasouls -y
                             # once per deployment: identity and issuer.key in .alma/
npx @adasouls/alma-cli delegate --capabilities analyze,attest
                             # once: the principal delegates alma.yaml's capabilities (connect 0.1.3 does not)
npm start -- whoami          # ALMA id, principal, delegation, almaVersion, kid
npm run check                # the standard, checked by a machine (tools/agent-check); CI runs it
npm run eval -- --replay     # the three eval cases against their recordings; --record re-records with the model
npm start -- analyse <tx>-<ix>   # needs ANTHROPIC_API_KEY; exit 3 = the model's answer failed a check, nothing written
                                 # takes a Koios snapshot first (votes, thresholds, treasury); --offline reuses the stored one
npm start -- review <tx>-<ix> --vote No --reason "why"   # writes rationale.jsonld, decision.json, *.sig.json
npm start -- review <tx>-<ix> --vote No --reason "why" --anchor-url ipfs://<cid>   # after voting on GovTool
npm start -- publish                      # into $GOVERNANCE_DIR/votes/; then git commit there
npm start -- anchor <tx>-<ix> --commit <sha> --check   # --anchor-url and --anchor-data-hash for the vote
npm start -- list
```

Exit code 2 when any anchor mismatched, so a cron job notices. Exit code 4
when `alma.yaml` or the delegation doesn't allow the command
(`refused by alma.yaml: …`): `analyse`, `review` and `publish` need an
identity and an active delegation; `ingest` and `constitution` only read
public data and run without one.

```
verified    8d6c…-0  InfoAction          14213 bytes
mismatch    3f1a…-0  TreasuryWithdrawals  expected 9b2c0e1f…  got 71aa03de…
unavailable c0de…-1  ParameterChange      HTTP 404
```

A mismatch keeps the bytes the proposer actually served (`anchor.bin`) next
to the verdict (`check.json`): a reviewer can see what was there.

## Use it from Claude Code

`.claude/agents/governance.md` at the root of this repository is a Claude
Code agent (Opus) that runs this analyst for you. It tells you what is
new or expiring, prepares one action, and records a vote you already
cast. It reads the governance kit (`cardano-governance`: policies, DRep
metadata, past votes) and never votes.

Restrictions come in two layers:

- For every session in this repository, the development session included
  (`.claude/settings.json` and `.claude/hooks/repo-guard.sh`): no
  `cardano-cli`, no signing or submitting scripts, no `git commit` or
  `git push` (only Matías commits), no reading `.env`, `.alma/` or key
  files. The deny rules catch the plain form of a command; the hook also
  catches variants such as `git -C . push` or `env git commit`, and
  blocks when it cannot run its checks.
- For this agent only (its frontmatter and
  `.claude/hooks/governance-guard.sh`): tools limited to Bash, Read,
  Grep and Glob; git only to read; no network tools, no package installs,
  no file writes or interpreters. It acts through `npm start -- …`.

Neither layer is a sandbox. Hooks in this repository run only after you
accept the folder's trust dialog.

Once per machine: `npm install`, `cp .env.example .env` and set
`ANTHROPIC_API_KEY` and `DREP_ID`, then `alma connect` and `alma delegate`
(see Run). After that, start the agent from the root of this repository
with `claude --agent governance` (plain `claude` is the development
session) and ask:

- "¿Qué hay para votar?" runs `gov watch`.
- "Analizá gov_action1…" (or a `<tx>#<ix>`, or a gov.tools link) runs
  ingest, constitution if needed, and analyse. It answers with the
  analysis, the proposed vote, and the EN/ES rationale to paste into
  GovTool.
- "Voté No en <action>, GovTool lo subió a ipfs://…, porque …" runs
  `gov review --anchor-url` and `gov publish`. You commit.

The flow on GovTool: open the action with the DRep wallet (Ledger), paste
the text from `govtool.md`, let GovTool pin it to IPFS, sign. The anchor
on chain is GovTool's file; `gov review --anchor-url` downloads it, hashes
it itself and keeps its exact bytes in `votes/<tx>-<ix>/rationale.jsonld`,
so the record still holds if GovTool stops pinning it.

## Layout

```
evals/cases/              what a good analysis of each fixture action must do; evals/recorded/ holds the model's answers
alma.yaml                 ALMA manifest: analyze, attest; no pay, no vote;
                          governance: cardano:mainnet, the vote is a person's, publish after decision
.alma/                    identity, delegation, issuer.key (alma connect; not in git)
src/alma.ts               loads alma.yaml + .alma/, guard() before every command
agent.yaml                profile, scope, budgets
escalation.yaml           the vote is the human's; who, how, recorded where
security.md               threat model
context/sources.yaml      Koios, anchors, Constitution: trust per source
events/schemas/           cardano.gov.action_observed (more as phases land)
src/koios.ts              the slice of Koios we read, validated with zod
src/context.ts            snapshot at analysis time: where the vote stands per class against its threshold,
                          Net Change Limit (context/treasury.yaml, verified against the DRep vote on it),
                          enacted withdrawals in the period and what remains, other actions from the same return address
context/treasury.yaml     the NCL AdaSouls recognises per period, citing the Info action; a new NCL is a PR
src/committee.ts          the Constitutional Committee's votes (Koios /proposal_votes) and their CIP-136 rationales, hash-verified
src/anchor.ts             fetch + blake2b-256 verify, size and time limits
src/store.ts              data/actions/<tx>-<ix>/{onchain.json, anchor.bin, check.json, context.json, cc.json, cc/<voter>.json}; data/koios/proposal_list.json
                          data/constitution/<hash>/{constitution.md, sections.json, source.json}
src/ingest.ts             the G1.1 pipeline
src/drep.ts               the DRep's voting record (Koios /drep_votes), data/drep/votes.json
src/watch.ts              gov watch: new and expiring actions, data/watch.json remembers what was seen
src/govtool.ts            govtool.md: the page to vote with on GovTool
src/constitution.ts       which Constitution is in force; the splitter (sections + guardrails)
src/constitution-sync.ts  gov constitution: fetch via anchor or mirrors, verify, store
src/facts.ts              the verified facts the model may cite; lovelace -> ADA exactly; CIP-108 fields
src/analysis.ts           schema, prompt assembly, the checks (figures, citations), markdown + rationale draft
src/analyse.ts            gov analyse: store -> prompt -> model -> checks -> files
src/model.ts              the one place the model is called (Anthropic SDK; injectable)
src/review.ts             gov review: decision.json, final rationale + anchor hash, signatures
src/signing.ts            analysis key (PKCS#8), alma-core issuer-signature shape, verifyRecord
src/publish.ts            gov publish (votes/ + README index), gov anchor (immutable URL + hash check), gov hash
prompts/analyse.v4.md     the system prompt, versioned (v1–v3 kept for older analyses)
src/cli.ts                gov ingest | list
test/                     fixtures recorded; nothing touches the network
```

## Tests

```bash
npm test      # offline (the model is simulated)
CONSTITUTION_FILE=path/to/cardano-constitution-2.txt npm test   # also gate 2: full text hashes to the on-chain anchor
npm run lint
```

## What an analysis looks like

`data/actions/<tx>-<ix>/analysis.md`: a header with the on-chain facts
and the anchor verdict; summary; what changes if it passes; the
Constitution sections it touches, each with *governs / supports /
tension*; tensions; budget notes; arguments for; arguments against; open
questions (including any instruction-like text found in the proposal);
the suggested vote with a confidence, marked *declared, not decided*;
conflict of interest; and a table of every figure used with the `FACTS`
path it came from. `analysis.json` holds the same plus the digests of the
inputs, the prompt version and the model. `rationale.draft.jsonld` is the
CIP-100 draft the human edits in review. `govtool.md` is the page to vote
with: the proposed vote, what to check first (anchor, conflict of
interest, open questions), and one text block to paste into GovTool's
"Provide context about your vote" (one field, 10000 characters at most;
GovTool turns it into the CIP-100 `body.comment` and pins it to IPFS).
The text argues the suggested vote in English and then in Spanish. If the
human decides otherwise, `gov review` refuses to publish that draft and
asks for their own text.

After `gov review`: `rationale.jsonld` (final, what gets anchored),
`decision.json` (vote, reason, whether it agrees with the analysis, the
analysis digest, the rationale's anchor hash, who decided, when),
`analysis.sig.json` and `decision.sig.json`: Ed25519 envelopes signed with
the agent's ALMA key, in alma-core's issuer-signature shape (`t`, `iss` =
`self:<agent ALMA id>`, `kid`, `agent`, `almaVersion` inside the payload,
JCS bytes signed). `analysis.json` also names the agent, the `almaVersion`
and every source with its digest (Koios JSON sha-256, anchor and
Constitution blake2b-256). Types `alma-governance-analysis/draft-1`
and `alma-governance-decision/draft-1` until G6.1 lands `alma-attestation/1`
in `alma-core`; verifiable now with the published public key.

Gates from the test plan covered in code: 3 (no invented figures), 4
(prompt injection quoted as data, delimiter escapes neutralised), 5
(citations resolve), 7 (rationale hash = blake2b-256 of the file bytes;
confirm once against `cardano-cli hash anchor-data --file-text`), 11
(analysis key separate from any chain key). Gate 6 (two humans read the
first five analyses cold) is a process, not code.

## Known gaps

- `gov review --anchor-url` does not yet check that the DRep's on-chain
  vote points at that same URL and hash (Koios `/drep_votes` has
  `meta_url`/`meta_hash`; the vote may not be indexed yet when you run it).
- Expiry dates in `gov watch` are the end of the expiration epoch computed
  from the tip; GovTool's date is the one to trust when they differ.
- The Net Change Limit is a reading of the DRep vote on an Info action, not
  a ledger state: `context/treasury.yaml` writes that reading down with the
  action it cites, and the code checks the DRep Yes against the bar. The
  Constitutional Committee's threshold is its quorum, not a protocol
  parameter: reported as unknown. ParameterChange DRep thresholds depend on
  the parameter group: reported as unknown.
- One indexer (Koios). `security.md` names cross-checking against a second
  provider as the mitigation for a lying indexer; not built.
- `ipfs://` anchors go through `IPFS_GATEWAY` (default in `.env.example`:
  `https://ipfs.io/ipfs/`). The gateway is untrusted like any host: the bytes
  still have to hash to the on-chain anchor hash, so a lying gateway yields
  a mismatch, never a false "verified". `check.json` records `fetchedFrom`.
  Unset, `ipfs://` anchors are recorded as unavailable.
- The static site and weekly digest from `votes/` (end of G1.5) are not
  built; `votes/README.md` is the index for now.
- No event is emitted yet: `events/schemas/cardano.gov.action_observed.json`
  is the contract, and emitting it waits for `alma-attestation/1` in
  `alma-core` and an SDK method for attestations about external subjects.
