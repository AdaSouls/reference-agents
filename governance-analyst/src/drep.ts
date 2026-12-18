import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { actionKey, type DrepVote, type KoiosClient, type Proposal } from "./koios.js";

/**
 * The AdaSouls DRep's own voting record, from the chain (Koios
 * `/drep_votes`), joined with the action types from `/proposal_list`.
 * The analysis reads it to say whether a suggested vote is consistent
 * with how the DRep voted on actions of the same type; `gov watch` reads
 * it to tell which expiring actions still lack a vote.
 *
 * Stored at `data/drep/votes.json`, with the sha-256 of the Koios answer
 * it was built from (STANDARD.md rule 4).
 */

export interface PastVote {
  proposalId: string;
  key: string;
  /** null when the action is not in the proposal list we had. */
  type: string | null;
  vote: "Yes" | "No" | "Abstain";
  votedAt: string;
  voteTxHash: string;
  rationaleUrl: string | null;
}

export interface DrepHistory {
  drepId: string;
  fetchedAt: string;
  source: string;
  /** sha-256 of the Koios JSON the history was built from. */
  digest: string;
  votes: PastVote[];
}

/** Newest first; a re-vote on the same action keeps only the latest (that is what counts on chain). */
export function buildHistory(votes: DrepVote[], proposals: Proposal[]): PastVote[] {
  const typeOf = new Map(proposals.map((p) => [actionKey(p), p.proposal_type as string]));
  const latest = new Map<string, DrepVote>();
  for (const v of votes) {
    const key = actionKey(v);
    const prev = latest.get(key);
    if (!prev || v.block_time > prev.block_time) latest.set(key, v);
  }
  return [...latest.values()]
    .sort((a, b) => b.block_time - a.block_time)
    .map((v) => ({
      proposalId: v.proposal_id,
      key: actionKey(v),
      type: typeOf.get(actionKey(v)) ?? null,
      vote: v.vote,
      votedAt: new Date(v.block_time * 1000).toISOString(),
      voteTxHash: v.vote_tx_hash,
      rationaleUrl: v.meta_url ?? null,
    }));
}

export async function fetchHistory(koios: KoiosClient, drepId: string, proposals: Proposal[], now = new Date()): Promise<DrepHistory> {
  const votes = await koios.drepVotes(drepId);
  return {
    drepId,
    fetchedAt: now.toISOString(),
    source: `/drep_votes?_drep_id=${drepId}`,
    digest: await sha256Hex(new TextEncoder().encode(JSON.stringify(votes))),
    votes: buildHistory(votes, proposals),
  };
}

export class DrepStore {
  constructor(private readonly dataDir: string) {}

  private file(): string {
    return path.join(this.dataDir, "drep", "votes.json");
  }

  async save(history: DrepHistory): Promise<void> {
    await mkdir(path.dirname(this.file()), { recursive: true });
    await writeFile(this.file(), JSON.stringify(history, null, 2) + "\n");
  }

  async read(): Promise<DrepHistory | undefined> {
    try {
      return JSON.parse(await readFile(this.file(), "utf8")) as DrepHistory;
    } catch {
      return undefined;
    }
  }
}

/** The earlier votes the analysis of an action of `type` should weigh: same type first, at most `max`. */
export function relevantVotes(history: DrepHistory | undefined, type: string, excludeKey: string, max = 15): PastVote[] {
  if (!history) return [];
  const others = history.votes.filter((v) => v.key !== excludeKey);
  return others.filter((v) => v.type === type).slice(0, max);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}
