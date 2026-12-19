import { z } from "zod";
import { fetchAnchor, type FetchAnchorOptions } from "./anchor.js";
import type { KoiosClient } from "./koios.js";

/**
 * The Constitutional Committee's votes on one action and the rationale each
 * member anchored with its vote (CIP-136), from Koios `/proposal_votes`.
 *
 * Each rationale is downloaded from exactly the URL the chain names and
 * accepted only if its blake2b-256 equals the on-chain hash. A rationale
 * that does not verify is recorded with its verdict and never shown to the
 * model as the member's reasons. Verified text is still untrusted data: it
 * is written by the member, quoted as data, and its claims stay theirs.
 */

/** `GET /proposal_votes?_proposal_id=`. */
export const proposalVoteSchema = z
  .object({
    block_time: z.number(),
    voter_role: z.enum(["ConstitutionalCommittee", "DRep", "SPO"]),
    voter_id: z.string().min(1),
    voter_hex: z.string().regex(/^[0-9a-f]+$/),
    voter_has_script: z.boolean().nullable().optional(),
    vote: z.enum(["Yes", "No", "Abstain"]),
    meta_url: z.string().nullable().optional(),
    meta_hash: z.string().nullable().optional(),
  })
  .passthrough();
export type ProposalVote = z.infer<typeof proposalVoteSchema>;

/** The CIP-136 body fields we read; everything else in the document is ignored. */
export const CC_FIELDS = ["summary", "rationaleStatement", "precedentDiscussion", "counterargumentDiscussion", "conclusion"] as const;
export type CcField = (typeof CC_FIELDS)[number];

export interface CommitteeRationale {
  /** Names the document gives for its authors: the member's own claim, not verified identity. */
  authors: string[];
  fields: Partial<Record<CcField, string>>;
  /** CIP-136 internalVote, as the member reports it. */
  internalVote: Record<string, number> | null;
  /** The action id the document says it is about; a mismatch is reported, not silently accepted. */
  govActionId: string | null;
}

export interface CommitteeVote {
  /** CIP-129 `cc_hot1…`: the hot credential that voted (on chain). */
  voterId: string;
  voterHex: string;
  hasScript: boolean | null;
  vote: "Yes" | "No" | "Abstain";
  votedAt: string;
  anchor: {
    url: string | null;
    hash: string | null;
    status: "verified" | "mismatch" | "unavailable" | "none";
    detail?: string;
    /** blake2b-256 of the bytes downloaded, when something was downloaded. */
    digest?: string;
  };
  /** Present only when the anchor verified and is a CIP-136 / CIP-100 JSON document. */
  rationale?: CommitteeRationale;
}

export interface CommitteeRecord {
  v: "governance-analyst-committee/1";
  proposalId: string;
  fetchedAt: string;
  source: string;
  /** sha-256 of the Koios answer the votes were read from. */
  digest: string;
  votes: CommitteeVote[];
}

/** One vote per member: a member that voted again counts only with its latest vote (as on chain). */
export function latestCommitteeVotes(votes: ProposalVote[]): ProposalVote[] {
  const latest = new Map<string, ProposalVote>();
  for (const v of votes) {
    if (v.voter_role !== "ConstitutionalCommittee") continue;
    const prev = latest.get(v.voter_hex);
    if (!prev || v.block_time > prev.block_time) latest.set(v.voter_hex, v);
  }
  return [...latest.values()].sort((a, b) => a.block_time - b.block_time);
}

/** Read the CIP-136 body out of verified bytes; undefined when they are not such a document. */
export function parseCommitteeRationale(bytes: Uint8Array): CommitteeRationale | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  const body = (doc as { body?: Record<string, unknown> } | null)?.body;
  if (!body || typeof body !== "object") return undefined;
  const fields: Partial<Record<CcField, string>> = {};
  for (const f of CC_FIELDS) if (typeof body[f] === "string" && (body[f] as string).trim()) fields[f] = (body[f] as string).trim();
  // CIP-100 documents carry their text in body.comment; read it as the statement.
  if (!fields.rationaleStatement && typeof body.comment === "string" && body.comment.trim()) fields.rationaleStatement = body.comment.trim();
  if (Object.keys(fields).length === 0) return undefined;
  const authors = Array.isArray((doc as { authors?: unknown }).authors)
    ? ((doc as { authors: unknown[] }).authors.map((a) => (a as { name?: unknown })?.name).filter((n): n is string => typeof n === "string" && n.trim() !== "")).map((n) => n.trim().slice(0, 80))
    : [];
  const iv = body.internalVote;
  const internalVote =
    iv && typeof iv === "object" && Object.values(iv).every((n) => typeof n === "number") ? (iv as Record<string, number>) : null;
  return { authors, fields, internalVote, govActionId: typeof body.govActionId === "string" ? body.govActionId : null };
}

export interface GatherCommitteeOptions {
  anchor?: FetchAnchorOptions;
  now?: () => Date;
  log?: (line: string) => void;
}

/**
 * The committee's votes and verified rationales for `proposalId`. Returns the
 * record and the raw bytes of every rationale downloaded (verified or not),
 * keyed by voter hex, so the caller can keep them as evidence.
 */
export async function gatherCommittee(
  koios: KoiosClient,
  proposalId: string,
  options: GatherCommitteeOptions = {}
): Promise<{ record: CommitteeRecord; raw: Map<string, Uint8Array> }> {
  const log = options.log ?? (() => {});
  const all = await koios.proposalVotes(proposalId);
  const votes = latestCommitteeVotes(all);
  const raw = new Map<string, Uint8Array>();
  const out = await Promise.all(
    votes.map(async (v): Promise<CommitteeVote> => {
      const base = {
        voterId: v.voter_id,
        voterHex: v.voter_hex,
        hasScript: v.voter_has_script ?? null,
        vote: v.vote,
        votedAt: new Date(v.block_time * 1000).toISOString(),
      };
      const fetched = await fetchAnchor(v.meta_url, v.meta_hash, options.anchor);
      if (fetched.bytes) raw.set(v.voter_hex, fetched.bytes);
      const c = fetched.check;
      const anchor: CommitteeVote["anchor"] = { url: v.meta_url ?? null, hash: v.meta_hash ?? null, status: c.status };
      if (c.status === "verified") anchor.digest = c.digest;
      if (c.status === "mismatch") {
        anchor.digest = c.digest;
        anchor.detail = `downloaded bytes hash to ${c.digest}, the chain says ${c.expected}`;
      }
      if (c.status === "unavailable") anchor.detail = c.reason;
      if (c.status !== "verified" || !fetched.bytes) return { ...base, anchor };
      const rationale = parseCommitteeRationale(fetched.bytes);
      if (!rationale) return { ...base, anchor: { ...anchor, detail: "verified, but not a CIP-136 / CIP-100 JSON document" } };
      if (rationale.govActionId && rationale.govActionId !== proposalId) {
        return { ...base, anchor: { ...anchor, detail: `verified, but the document says it is about ${rationale.govActionId}` }, rationale };
      }
      return { ...base, anchor, rationale };
    })
  );
  const verified = out.filter((v) => v.rationale).length;
  log(`committee: ${out.length} vote(s), ${verified} with a verified rationale`);
  return {
    record: {
      v: "governance-analyst-committee/1",
      proposalId,
      fetchedAt: (options.now ?? (() => new Date()))().toISOString(),
      source: `/proposal_votes?_proposal_id=${proposalId}`,
      digest: await sha256Hex(new TextEncoder().encode(JSON.stringify(all))),
      votes: out,
    },
    raw,
  };
}

/** The member's text the model may quote figures from: the verified rationale fields, joined. */
export function committeeText(vote: CommitteeVote): string | undefined {
  if (!vote.rationale) return undefined;
  return CC_FIELDS.map((f) => vote.rationale!.fields[f]).filter(Boolean).join("\n\n");
}

/** Per member, at most this many characters of rationale go into the prompt; the rest stays on disk. */
export const CC_PROMPT_CHARS = 6_000;

const CC_OPEN = "<committee-rationale>";
const CC_CLOSE = "</committee-rationale>";
const neutraliseCc = (s: string) => s.replace(/<\/?committee-rationale>/gi, "[committee-rationale tag removed]");

/** The COMMITTEE_VOTES block of the prompt: chain facts per vote, then the member's own words as data. */
export function committeePrompt(record: CommitteeRecord | undefined): string {
  if (!record) return "(not available: no committee snapshot; run without --offline)";
  if (record.votes.length === 0) return "(no Constitutional Committee member has voted on this action yet)";
  return record.votes
    .map((v) => {
      const head = `voter ${v.voterId} · vote ${v.vote} · voted ${v.votedAt.slice(0, 10)} · rationale anchor ${v.anchor.status}${v.anchor.detail ? ` (${v.anchor.detail})` : ""}`;
      if (!v.rationale || v.anchor.status !== "verified") return `${head}\n(no verified rationale: do not attribute reasons to this member)`;
      const r = v.rationale;
      const order: CcField[] = ["summary", "conclusion", "rationaleStatement", "counterargumentDiscussion", "precedentDiscussion"];
      let budget = CC_PROMPT_CHARS;
      const parts: string[] = [];
      for (const f of order) {
        const t = r.fields[f];
        if (!t || budget <= 0) continue;
        const cut = t.length > budget ? `${t.slice(0, budget)} […cut by the analyst; ${t.length - budget} more characters on disk]` : t;
        budget -= Math.min(t.length, budget);
        parts.push(`[${f}]\n${neutraliseCc(cut)}`);
      }
      const who = r.authors.length ? `authors named in the document (their claim): ${r.authors.join(", ")}` : "no authors named";
      const iv = r.internalVote ? ` · internalVote ${JSON.stringify(r.internalVote)}` : "";
      return `${head}\n${who}${iv}\n${CC_OPEN}\n${parts.join("\n\n")}\n${CC_CLOSE}`;
    })
    .join("\n\n");
}

/** Markdown for analysis.md: one row per vote, from the chain and the hash check only. */
export function renderCommitteeTable(record: CommitteeRecord | undefined): string {
  if (!record) return "";
  const rows = record.votes.map((v) => {
    const who = v.rationale?.authors.length ? v.rationale.authors.join(", ").replace(/[|`*_<>[\]]/g, " ") : "";
    const anchor = v.anchor.url ? `${v.anchor.status}${v.anchor.detail ? `: ${v.anchor.detail.replace(/[|]/g, " ")}` : ""}` : "no rationale anchored";
    return `| \`${v.voterId}\` | ${who} | **${v.vote}** | ${v.votedAt.slice(0, 10)} | ${anchor} |`;
  });
  return [
    `## Constitutional Committee (${record.votes.length} vote(s), fetched ${record.fetchedAt})`,
    "",
    record.votes.length
      ? ["| Member (hot credential) | Authors named (their claim) | Vote | Date | Rationale anchor |", "| --- | --- | --- | --- | --- |", ...rows].join("\n")
      : "No member has voted yet.",
    "",
  ].join("\n");
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}
