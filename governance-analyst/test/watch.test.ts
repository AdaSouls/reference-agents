import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildHistory, DrepStore, relevantVotes } from "../src/drep.js";
import { ingest } from "../src/ingest.js";
import { drepVoteSchema, endOfEpoch, KoiosClient, proposalListSchema, tipSchema } from "../src/koios.js";
import { ActionStore, type ActionCheckRecord } from "../src/store.js";
import { plainTitle, renderWatch, watch } from "../src/watch.js";

const fixtures = path.join(import.meta.dirname, "fixtures");
const DREP = "drep1fixtureadasouls";
/** block_time of the recorded tip (epoch 605, slot 300000 of 432000). */
const T = 1793000000;

/** Koios as recorded: proposal list, tip, the DRep's votes. Anchors are not fetched by watch. */
async function recordedFetch(input: string | URL | Request): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  const json = async (f: string) => new Response(await readFile(path.join(fixtures, f)), { headers: { "content-type": "application/json" } });
  if (url.endsWith("/proposal_list")) return json("proposal_list.json");
  if (url.endsWith("/tip")) return json("tip.json");
  if (url.endsWith(`/drep_votes?_drep_id=${DREP}`)) return json("drep_votes.json");
  if (url.startsWith("https://anchors.example/")) return new Response("not found", { status: 404 });
  throw new Error(`unexpected fetch in test: ${url}`);
}
const koios = () => new KoiosClient({ baseUrl: "https://koios.example/api/v1", fetch: recordedFetch as unknown as typeof fetch });

let dataDir: string;
beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "gov-watch-"));
});
afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("koios tip and DRep votes", () => {
  it("parses the recorded answers and dates the end of an epoch from the tip", async () => {
    const tip = tipSchema.parse(JSON.parse(await readFile(path.join(fixtures, "tip.json"), "utf8"))[0]);
    expect(tip.epoch_no).toBe(605);
    // Epoch 605 ends 132000 s after the tip; each later epoch adds 5 days.
    expect(endOfEpoch(605, tip) - T).toBe(132_000);
    expect(endOfEpoch(606, tip) - T).toBe(132_000 + 432_000);
    await expect(new KoiosClient().drepVotes("not-a-drep")).rejects.toThrow(/not a CIP-129 DRep id/);
  });

  it("keeps the latest vote per action, newest first, with the action type when known", async () => {
    const votes = drepVoteSchema.array().parse(JSON.parse(await readFile(path.join(fixtures, "drep_votes.json"), "utf8")));
    const proposals = proposalListSchema.parse(JSON.parse(await readFile(path.join(fixtures, "proposal_list.json"), "utf8")));
    const history = buildHistory(votes, proposals);
    expect(history.map((v) => [v.type, v.vote])).toEqual([
      ["InfoAction", "Yes"],
      ["HardForkInitiation", "Yes"], // re-voted: No, then Yes; Yes is what counts
      [null, "Abstain"], // not in the proposal list we had
    ]);
    expect(history[0].votedAt).toBe(new Date((T - 86400) * 1000).toISOString());
  });
});

describe("gov ingest with a DRep", () => {
  it("stores the DRep's voting record with the digest of what Koios answered", async () => {
    const store = new DrepStore(dataDir);
    const summary = await ingest(koios(), new ActionStore(dataDir), { drep: { id: DREP, store }, now: () => new Date(T * 1000) });
    expect(summary.drepVotes).toBe(3);
    const history = await store.read();
    expect(history).toMatchObject({ drepId: DREP, source: `/drep_votes?_drep_id=${DREP}` });
    expect(history!.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(relevantVotes(history, "HardForkInitiation", "x").map((v) => v.vote)).toEqual(["Yes"]);
    // The action being analysed is never its own precedent.
    expect(relevantVotes(history, "InfoAction", history!.votes[0].key)).toEqual([]);
    expect(relevantVotes(undefined, "InfoAction", "x")).toEqual([]);
  });
});

describe("gov watch", () => {
  it("reports new actions and those expiring within the window, with the DRep's vote", async () => {
    const actions = new ActionStore(dataDir);
    const now = () => new Date(T * 1000);
    const report = await watch(koios(), actions, dataDir, { drep: { id: DREP, store: new DrepStore(dataDir) }, now });
    expect(report.epoch).toBe(605);
    expect(report.open).toBe(3); // the enacted hard fork is not open
    const [first, second, third] = report.items;
    expect([first.type, second.type, third.type]).toEqual(["InfoAction", "TreasuryWithdrawals", "ParameterChange"]);
    // Expiration 606: ends 564000 s (6.5 days) after the tip. 607: 11.5 days.
    expect(first).toMatchObject({ expiresEpoch: 606, daysLeft: 6.5, expiringSoon: true, isNew: true, analysed: false, decided: false });
    expect(first.deadline).toBe(new Date((T + 564_000) * 1000).toISOString());
    expect(third).toMatchObject({ expiresEpoch: 607, daysLeft: 11.5, expiringSoon: false });
    expect(first.drepVote).toBe("Yes");
    expect(second.drepVote).toBeNull();
    expect(first.govtoolUrl).toBe(`https://gov.tools/governance_actions/${first.proposalId}`);
    expect(report.needsAttention).toBe(true);

    // Second run: nothing is new any more; an expiring action the DRep did not vote on still needs attention.
    const again = await watch(koios(), actions, dataDir, { drep: { id: DREP, store: new DrepStore(dataDir) }, now });
    expect(again.items.every((i) => !i.isNew)).toBe(true);
    expect(again.needsAttention).toBe(true);

    // With a 3-day window and everything already seen, nothing needs attention.
    const calm = await watch(koios(), actions, dataDir, { drep: { id: DREP, store: new DrepStore(dataDir) }, now, days: 3 });
    expect(calm.needsAttention).toBe(false);
  });

  it("knows which actions have an analysis and a decision", async () => {
    const actions = new ActionStore(dataDir);
    const first = (await watch(koios(), actions, dataDir, {})).items[0];
    await mkdir(actions.dir(first.key), { recursive: true });
    await writeFile(path.join(actions.dir(first.key), "analysis.json"), "{}");
    const item = (await watch(koios(), actions, dataDir, {})).items.find((i) => i.key === first.key)!;
    expect(item).toMatchObject({ analysed: true, decided: false });
    expect(item.drepVote).toBeUndefined();
  });

  it("takes the title from the verified anchor when Koios has none, never from an unverified one", async () => {
    const actions = new ActionStore(dataDir);
    const [a, b] = (await watch(koios(), actions, dataDir, {})).items;
    expect(a).toMatchObject({ title: null, titleFrom: null });
    const doc = (title: string) => new TextEncoder().encode(JSON.stringify({ body: { title } }));
    const check = (key: string, anchor: ActionCheckRecord["anchor"]) =>
      actions.saveCheck(key, { key, proposalId: "x", checkedAt: "t", anchorUrl: "u", anchorHash: "h", anchor });
    await actions.saveAnchor(a.key, doc("Fund the\nthing"));
    await check(a.key, { status: "verified", digest: "d", bytes: 1 });
    await actions.saveAnchor(b.key, doc("Not the proposer's"));
    await check(b.key, { status: "mismatch", digest: "d", expected: "e", bytes: 1 });
    const items = (await watch(koios(), actions, dataDir, {})).items;
    expect(items.find((i) => i.key === a.key)).toMatchObject({ title: "Fund the thing", titleFrom: "anchor" });
    expect(items.find((i) => i.key === b.key)).toMatchObject({ title: null, titleFrom: null });
  });

  it("renders a short report in Spanish and says when it cannot tell what the DRep voted", async () => {
    const report = await watch(koios(), new ActionStore(dataDir), dataDir, { now: () => new Date(T * 1000) });
    const text = renderWatch(report);
    expect(text).toContain("Época 605 · 3 acciones abiertas");
    expect(text).toContain("Vencen en 7 días o menos (2)");
    expect(text).toContain("DREP_ID no configurado");
  });

  it("reduces a proposer's title to one plain, bounded line", () => {
    expect(plainTitle("Fund‮ the <b>thing</b>\n\nnow `rm -rf`")).toBe("Fund the bthing/b now rm -rf");
    expect(plainTitle("x".repeat(300))!.length).toBe(120);
    expect(plainTitle(42)).toBeNull();
    expect(plainTitle("   ")).toBeNull();
  });
});
