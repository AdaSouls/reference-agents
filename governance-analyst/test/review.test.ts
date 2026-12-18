import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { anchorDigest } from "../src/anchor.js";
import { analyseAction } from "../src/analyse.js";
import { splitConstitution } from "../src/constitution.js";
import { ingestOne } from "../src/ingest.js";
import { proposalListSchema } from "../src/koios.js";
import type { Completer } from "../src/model.js";
import { decidedByFromEscalation, reviewAction } from "../src/review.js";
import { generateKeyFile, loadSigner, verifyRecord } from "../src/signing.js";
import { ActionStore, ConstitutionStore } from "../src/store.js";

const fixtures = path.join(import.meta.dirname, "fixtures");

describe("gov review", () => {
  let dataDir: string;
  let key: string;
  let actions: ActionStore;

  const answer = {
    summary: "Fixture summary.",
    whatChangesIfPassed: "Nothing real.",
    constitutionSections: [{ id: "art-1-sec-1", relation: "governs", note: "n" }],
    tensions: [],
    budgetNotes: "Deposit 100000 ADA.",
    argumentsFor: ["a"],
    argumentsAgainst: ["b"],
    openQuestions: [],
    suggestedVote: { vote: "Yes", confidence: 0.6, reason: "r" },
    conflictOfInterest: { applies: false, reason: "none" },
    pastVotes: "No earlier votes of this type.",
    rationale: { en: "We vote Yes: it is an info action with a verified anchor.", es: "Votamos Sí: es una acción informativa con el anchor verificado." },
    figures: [{ label: "deposit", value: "100000 ADA", source: "FACTS.deposit.ada" }],
  };
  const completer: Completer = { model: "fake", async complete() { return JSON.stringify(answer); } };

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "gov-rev-"));
    actions = new ActionStore(dataDir);
    const p = proposalListSchema.parse(JSON.parse(await readFile(path.join(fixtures, "proposal_list.json"), "utf8")))[0];
    const f = (async () => new Response(await readFile(path.join(fixtures, "anchors", "info-good.jsonld")))) as unknown as typeof fetch;
    await ingestOne(p, actions, { anchor: { fetch: f } });
    const constitutions = new ConstitutionStore(dataDir);
    const text = await readFile(path.join(fixtures, "constitution-excerpt.md"));
    const ch = anchorDigest(text);
    await constitutions.save(ch, text, splitConstitution(text.toString("utf8")), {
      hash: ch, anchorUrl: "ipfs://x", actionKey: "k", proposalId: "g", enactedEpoch: 609, verifiedAt: "", bytes: 1, sections: 1, guardrails: 1,
    });
    key = `${"1".repeat(64)}-0`;
    await analyseAction(key, actions, constitutions, { provenance: { agent: "alma:main:agent:test", almaVersion: "a".repeat(64) }, system: "s", completer, conflictOfInterestPolicy: "" });
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("reads who decides from escalation.yaml", async () => {
    const d = await decidedByFromEscalation(path.join(import.meta.dirname, "..", "escalation.yaml"));
    expect(d.person).toBe("Matías Falcone");
  });

  it("records the decision, writes the final rationale, and hashes it like cardano-cli", async () => {
    const r = await reviewAction(key, actions, {
      vote: "Yes",
      reason: "Informative, and the anchor verifies.",
      decidedBy: { person: "Matías Falcone", role: "DRep" },
      now: () => new Date("2026-11-04T02:00:00Z"),
    });
    expect(r.decision).toMatchObject({ vote: "Yes", suggestedVote: "Yes", agreesWithAnalysis: true, decidedBy: { person: "Matías Falcone" } });
    const rationaleBytes = await readFile(r.files.rationale);
    expect(anchorDigest(rationaleBytes)).toBe(r.decision.rationale.anchorHash);
    const rationale = JSON.parse(rationaleBytes.toString("utf8")) as { body: { comment: string } };
    expect(rationale.body.comment.startsWith("VOTE: Yes.\n\nWhy we vote this way: Informative")).toBe(true);
    expect(rationale.body.comment).toContain("We vote Yes");
    expect(rationale.body.comment).toContain("Votamos Sí");
    expect(r.decision.rationale.url).toBeUndefined();
    const decision = JSON.parse(await readFile(r.files.decision, "utf8"));
    expect(decision.analysisDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(r.files.decisionSignature).toBeUndefined();
  });

  it("refuses to publish a draft that argues the other vote; a rationale of your own is fine", async () => {
    const decidedBy = { person: "Matías Falcone", role: "DRep" };
    await expect(reviewAction(key, actions, { vote: "No", reason: "Not accountable.", decidedBy })).rejects.toThrow(/argues Yes and you decided No/);
    const r = await reviewAction(key, actions, { vote: "No", reason: "Not accountable.", rationaleComment: "VOTE: No.\n\nWe vote No: nobody is accountable.", decidedBy });
    expect(r.decision).toMatchObject({ vote: "No", agreesWithAnalysis: false });
    const rationale = JSON.parse(await readFile(r.files.rationale, "utf8")) as { body: { comment: string } };
    expect(rationale.body.comment).toBe("VOTE: No.\n\nWe vote No: nobody is accountable.");
  });

  it("records the rationale GovTool published: its exact bytes, its hash, where it lives", async () => {
    const decidedBy = { person: "Matías Falcone", role: "DRep" };
    const draft = JSON.parse(await readFile(path.join(actions.dir(key), "rationale.draft.jsonld"), "utf8")) as { body: { comment: string } };
    // What GovTool builds from the pasted text: CIP-100 JSON-LD, pretty-printed with two spaces, no trailing newline.
    const govtoolFile = (comment: string) => new TextEncoder().encode(JSON.stringify({ "@context": { "@language": "en-us" }, hashAlgorithm: "blake2b-256", body: { comment } }, null, 2));
    const bytes = govtoolFile(draft.body.comment);
    const url = "ipfs://bafkreigovtoolfixture";
    const r = await reviewAction(key, actions, { vote: "Yes", reason: "ok", decidedBy, externalRationale: { url, bytes } });
    expect(new Uint8Array(await readFile(r.files.rationale))).toEqual(bytes);
    expect(r.decision.rationale).toMatchObject({ anchorHash: anchorDigest(bytes), bytes: bytes.length, url, editedFromDraft: false });

    const edited = govtoolFile("VOTE: No\n\nWe vote No after all.");
    const r2 = await reviewAction(key, actions, { vote: "No", reason: "changed my mind", decidedBy, externalRationale: { url, bytes: edited, expectedHash: anchorDigest(edited) } });
    expect(r2.decision.rationale.editedFromDraft).toBe(true);

    await expect(reviewAction(key, actions, { vote: "Yes", reason: "ok", decidedBy, externalRationale: { url, bytes, expectedHash: "0".repeat(64) } })).rejects.toThrow(/hashes to/);
    await expect(reviewAction(key, actions, { vote: "Yes", reason: "ok", decidedBy, externalRationale: { url, bytes: new TextEncoder().encode("<html>") } })).rejects.toThrow(/not JSON/);
  });

  it("signs analysis and decision with the analysis key; anyone verifies with the public key", async () => {
    const keyFile = path.join(dataDir, "analysis.key");
    const { kid, publicKeyHex } = await generateKeyFile(keyFile);
    const signer = await loadSigner(keyFile);
    expect(signer.kid).toBe(kid);
    const r = await reviewAction(key, actions, { vote: "Yes", reason: "ok", decidedBy: { person: "Matías Falcone", role: "DRep" }, signer, issuer: "self:alma:main:agent:test", provenance: { agent: "alma:main:agent:test", almaVersion: "b".repeat(64) } });
    const pub = Uint8Array.from(publicKeyHex.match(/../g)!, (h) => parseInt(h, 16));
    const dec = JSON.parse(await readFile(r.files.decisionSignature!, "utf8"));
    const ana = JSON.parse(await readFile(r.files.analysisSignature!, "utf8"));
    expect(dec.payload).toMatchObject({ t: "alma-governance-decision/draft-1", iss: "self:alma:main:agent:test", agent: "alma:main:agent:test", almaVersion: "b".repeat(64), kid, vote: "Yes", rationaleHash: r.decision.rationale.anchorHash, decidedBy: "Matías Falcone" });
    expect(ana.payload).toMatchObject({ t: "alma-governance-analysis/draft-1", kid, analysisDigest: r.decision.analysisDigest });
    expect(await verifyRecord(dec, pub)).toBe(true);
    expect(await verifyRecord(ana, pub)).toBe(true);
    // Tampering with one byte of the payload breaks it.
    const tampered = { ...dec, payload: { ...dec.payload, vote: "No" } };
    expect(await verifyRecord(tampered, pub)).toBe(false);
    // The key file is private to the owner.
    const { mode } = await import("node:fs/promises").then((fs) => fs.stat(keyFile));
    expect(mode & 0o077).toBe(0);
  });
});
