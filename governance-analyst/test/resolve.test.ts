import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Proposal } from "../src/koios.js";
import { ActionStore } from "../src/store.js";

describe("what a person types, as a store key", () => {
  it("takes tx-ix, tx#ix, a gov_action id and a GovTool URL", async () => {
    const store = new ActionStore(await mkdtemp(path.join(tmpdir(), "resolve-")));
    const tx = "6b40978780eb15f44786329b39c947f5ff37162464ec4947dcffb55d9139adc7";
    const id = "gov_action1ddqf0puqav2lg3uxx2dnnj287hlnw93yvnkyj37ul764myfe4hrsq7exfux";
    await store.saveOnchain(`${tx}-0`, { proposal_id: id, proposal_tx_hash: tx, proposal_index: 0 } as Proposal);
    expect(await store.resolveKey(`${tx}-0`)).toBe(`${tx}-0`);
    expect(await store.resolveKey(`${tx.toUpperCase()}#0`)).toBe(`${tx}-0`);
    expect(await store.resolveKey(id)).toBe(`${tx}-0`);
    expect(await store.resolveKey(`https://gov.tools/governance_actions/${id}`)).toBe(`${tx}-0`);
    expect(await store.resolveKey("gov_action1notstored")).toBeUndefined();
    expect(await store.resolveKey("hello")).toBeUndefined();
  });
});
