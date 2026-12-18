import { z } from "zod";

/**
 * The slice of Koios we read (https://api.koios.rest, OpenAPI
 * `koiosapi-mainnet.yaml`). Read-only; one indexer's view of the chain,
 * which security.md treats as untrusted-but-consistent until a second
 * provider cross-checks it.
 */

export const PROPOSAL_TYPES = [
  "ParameterChange",
  "HardForkInitiation",
  "TreasuryWithdrawals",
  "NoConfidence",
  "NewCommittee",
  "NewConstitution",
  "InfoAction",
] as const;
export type ProposalType = (typeof PROPOSAL_TYPES)[number];

/** `GET /proposal_list`. Unknown fields are kept (passthrough) so the raw record is stored whole. */
export const proposalSchema = z
  .object({
    block_time: z.number().nullable().optional(),
    /** CIP-129 bech32, `gov_action1...`. */
    proposal_id: z.string().min(1),
    proposal_tx_hash: z.string().regex(/^[0-9a-f]{64}$/),
    proposal_index: z.number().int().nonnegative(),
    proposal_type: z.enum(PROPOSAL_TYPES),
    proposal_description: z.unknown().optional(),
    previous_gov_action_proposal_id: z.string().nullable().optional(),
    deposit: z.union([z.string(), z.number()]).nullable().optional(),
    return_address: z.string().nullable().optional(),
    proposed_epoch: z.number().int().nullable().optional(),
    ratified_epoch: z.number().int().nullable().optional(),
    enacted_epoch: z.number().int().nullable().optional(),
    dropped_epoch: z.number().int().nullable().optional(),
    expired_epoch: z.number().int().nullable().optional(),
    expiration: z.number().int().nullable().optional(),
    meta_url: z.string().nullable().optional(),
    /** blake2b-256 of the anchor bytes, hex. */
    meta_hash: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
    meta_json: z.unknown().optional(),
    meta_comment: z.string().nullable().optional(),
    meta_language: z.string().nullable().optional(),
    meta_is_valid: z.boolean().nullable().optional(),
    withdrawal: z.unknown().optional(),
    param_proposal: z.unknown().optional(),
  })
  .passthrough();
export type Proposal = z.infer<typeof proposalSchema>;

export const proposalListSchema = z.array(proposalSchema);

/** Open = not yet ratified, enacted, dropped or expired. */
export function isOpen(p: Proposal): boolean {
  return p.ratified_epoch == null && p.enacted_epoch == null && p.dropped_epoch == null && p.expired_epoch == null;
}

/** The directory name PLAN.md uses: `<tx id>-<index>`. */
export function actionKey(p: Pick<Proposal, "proposal_tx_hash" | "proposal_index">): string {
  return `${p.proposal_tx_hash}-${p.proposal_index}`;
}

export interface KoiosOptions {
  baseUrl?: string;
  apiKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class KoiosClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: KoiosOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "https://api.koios.rest/api/v1").replace(/\/$/, "");
    this.apiKey = options.apiKey || undefined;
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  private async get(path: string): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, { headers, signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`koios ${path}: HTTP ${res.status}`);
    return res.json();
  }

  /** Every governance action Koios knows about; filter with `isOpen` for the live ones. */
  async proposalList(): Promise<Proposal[]> {
    const parsed = proposalListSchema.safeParse(await this.get("/proposal_list"));
    if (!parsed.success) throw new Error(`koios /proposal_list: unexpected shape: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  }

  /** The chain tip: the current epoch and where in it we are. */
  async tip(): Promise<Tip> {
    const parsed = z.array(tipSchema).min(1).safeParse(await this.get("/tip"));
    if (!parsed.success) throw new Error(`koios /tip: unexpected shape: ${parsed.error.issues[0]?.message}`);
    return parsed.data[0];
  }

  /** Every vote a DRep cast (`/drep_votes`), as Koios reports it. */
  async drepVotes(drepId: string): Promise<DrepVote[]> {
    if (!/^drep1[0-9a-z]+$/.test(drepId)) throw new Error(`not a CIP-129 DRep id: ${drepId}`);
    const parsed = z.array(drepVoteSchema).safeParse(await this.get(`/drep_votes?_drep_id=${drepId}`));
    if (!parsed.success) throw new Error(`koios /drep_votes: unexpected shape: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  }
}

/** `GET /tip`. */
export const tipSchema = z
  .object({
    epoch_no: z.number().int(),
    /** Slot within the epoch. */
    epoch_slot: z.number().int(),
    /** Unix seconds of the tip block. */
    block_time: z.number(),
  })
  .passthrough();
export type Tip = z.infer<typeof tipSchema>;

/** `GET /drep_votes?_drep_id=`. */
export const drepVoteSchema = z
  .object({
    proposal_id: z.string().min(1),
    proposal_tx_hash: z.string().regex(/^[0-9a-f]{64}$/),
    proposal_index: z.number().int().nonnegative(),
    vote_tx_hash: z.string().regex(/^[0-9a-f]{64}$/),
    block_time: z.number(),
    vote: z.enum(["Yes", "No", "Abstain"]),
    meta_url: z.string().nullable().optional(),
    meta_hash: z.string().nullable().optional(),
  })
  .passthrough();
export type DrepVote = z.infer<typeof drepVoteSchema>;

/** Mainnet Shelley-era epochs: 432000 one-second slots, 5 days. */
export const EPOCH_SECONDS = 432_000;

/**
 * The end of epoch `epoch` in unix seconds, from the tip. An action whose
 * Koios `expiration` is E can be voted on until E ends. Approximate by a
 * slot or two; when it differs from GovTool's date, GovTool's is the one
 * to trust.
 */
export function endOfEpoch(epoch: number, tip: Tip): number {
  return tip.block_time - tip.epoch_slot + EPOCH_SECONDS + (epoch - tip.epoch_no) * EPOCH_SECONDS;
}
