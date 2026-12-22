# treasury-agent

Reference implementation of AdaSouls's headline scenario: **"put 500
USDC of idle treasury to work."** Demonstrates ALMA identity, delegation,
self/counterparty policy, `EconomicAction` execution, and audit history
— built entirely against `@adasouls/sdk`, no internal shortcuts. If this agent needed
something the SDK doesn't expose, that would be an SDK gap to fix, not
something special-cased here.

`src/treasury-agent.ts` is the actual agent — every line in it talks to
AdaSouls through nothing but the public SDK. `src/setup.ts` is the
one-time admin bootstrap (create an org, agent, policies, a delegation,
an API key) that a human does once, over real REST with a real Auth0
token — not part of the agent's own runtime. (The AdaSouls console can
do the same by hand.)

`setup.ts` reads [`treasury-agent.yaml`](treasury-agent.yaml), an ALMA
Agent Manifest (`@adasouls/alma-manifest`), instead of hardcoding the
policy and delegation shape: the agent's configuration is expressed as,
and reproduced from, that one file.

## Setup

```bash
npm install
cp .env.example .env
```

1. Get a real Auth0 access token the same way `adasouls-api`'s own docs
   describe (client_credentials grant against your Auth0 tenant) and set
   it as `AUTH0_TOKEN` in `.env`.
2. Point `ADASOULS_API_URL` at a running `adasouls-api` (e.g.
   `http://localhost:3000/v1` for local dev).
3. `npm run setup` — creates the organization/agent/policies/delegation/
   API key, and prints the `ADASOULS_API_KEY`/`AGENT_ID` to put in `.env`.
4. `npm start` — runs the actual demo: puts 500 USDC to work, then
   prints the agent's identity/authority/reputation/recent history.

## Paying from the agent's own wallet

`npm run pay-from-wallet` pays the vendor from the agent's own wallet
(Base Sepolia USDC) through the SDK's guarded wallet
([`src/guarded-treasury.ts`](src/guarded-treasury.ts)). AdaSouls
authorizes the payment first, and the wallet sends exactly what was
authorized. The signer lives inside the one `send` function in
[`src/pay-from-wallet.ts`](src/pay-from-wallet.ts), and nothing else
sees it. The agent needs its wallet connected in "self" mode. Set
`AGENT_WALLET_PRIVATE_KEY` (and optionally `BASE_SEPOLIA_RPC_URL`) in
`.env`.

**Payment records are on disk, in `PAYMENTS_DIR` (default
`.adasouls/payments`).** The wallet writes each payment down before
sending it, using `FilePaymentStore`, never the SDK's in-memory default.
Because of that, a process that stops at any point can just be run again
with the same `PAYMENT_RUN_ID`:

- The API returns the same action for that run (its Idempotency-Key).
- The wallet finds its record and reports or reconciles the payment
  instead of sending it again.

A payment whose outcome the wallet can't tell (it stopped while
sending) fails with `PaymentInDoubtError` and is never resent on its
own; check the wallet, then `wallet.report()` or `wallet.forget()`.
Keep the directory across deploys, and on a local disk.

## Testing

```bash
# in adasouls-api: podman-compose up -d, npm run dev, then:
cd adasouls-api && npm run create-treasury-agent-test-fixture
# copy the printed export lines, then in this repo:
ADASOULS_API_URL="http://localhost:<port>/v1" \
ADASOULS_TEST_API_KEY="ak_..." \
ADASOULS_TEST_AGENT_ID="alma:main:agent:..." \
npm test
```

`create-treasury-agent-test-fixture` reads the exact same
`treasury-agent.yaml` `src/setup.ts` does (via `@adasouls/alma-manifest`)
but calls `adasouls-api`'s service layer directly instead of REST, so
the test suite doesn't need a live Auth0 token — the two can't silently
drift since there's only one manifest, not two hand-written copies of
its values.

## Paying from the owner's Safe, inside an on-chain role

Set `ROLES_MODIFIER` and `ROLE_KEY` and the agent's work wallet is its
owner's Safe. `AGENT_WALLET_PRIVATE_KEY` is then only the agent's
signer: it holds no funds, and it sends each authorized payment through
the Safe's Zodiac Roles Modifier (`rolesPayment` in the SDK). The chain
refuses anything outside the role the owners signed, whatever this code
or AdaSouls says.

`pilot/alma.yaml` holds the rules of the one-agent pilot on Base
Sepolia, scaled down for test USDC: approval above 1 USDC, at most 2 per
payment and 3 per day. The same file gives the role (adasouls-engine,
`npm run apply-roles`, signed by the Safe's owners) and the policy
(adasouls-api, `npm run setup-pilot`), so the two can't drift.

```bash
npm run pay-from-wallet -- 0.5          # inside the limits: authorized, sent through the role, verified
npm run pay-from-wallet -- 1.5          # above the approval threshold: held, nothing is sent (exit code 2)
npm run attempt-outside-limits -- 1.5   # held, then sent anyway: the chain blocks it
```

`attempt-outside-limits` does on purpose what the guarded wallet exists
to prevent: it ignores AdaSouls' answer and sends the payment with the
agent's key. The transaction is mined as failed, nothing moves, and it
prints why (`ParameterGreaterThanAllowed`, `OrViolation` for a payee
that isn't listed, `AllowanceExceeded`). Pass a second argument to try
another payee address.

Run on Base Sepolia on 2026-12-22 against a local adasouls-api: 1.5 USDC
was held for approval, and the transfer sent anyway failed on chain with
`ParameterGreaterThanAllowed`. Not yet run: a payment inside the limits.

## Known gaps

- `npm run pay-from-wallet` is covered by mocked tests
  (`test/guarded-treasury.test.ts`, including a restart between sending
  and reporting), not yet by a run against a live API and Base Sepolia.

- `src/setup.ts` hasn't been verified end to end against a real Auth0
  token. The test suite verifies the actual agent runtime
  (`src/treasury-agent.ts`) via the service-layer fixture instead, which
  is the part that matters for "zero internal shortcuts."
- No CI integration run yet — same reasoning as `adasouls-sdk-typescript`'s
  README (no deployed `dev` environment to point at).
