import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AnchorCheck } from "./anchor.js";
import type { Proposal } from "./koios.js";

/**
 * `data/actions/<tx>-<ix>/`:
 *   onchain.json    the Koios record, as received
 *   anchor.bin      the anchor bytes, when something was downloaded (verified or not)
 *   check.json      the verdict, with when it was taken
 *
 * Files, not a database: the directory is the evidence trail a reviewer
 * opens, and `votes/` in cardano-governance mirrors its keys.
 */

export interface ActionCheckRecord {
  key: string;
  proposalId: string;
  checkedAt: string;
  anchorUrl: string | null;
  anchorHash: string | null;
  anchor: AnchorCheck;
  /** Where the bytes came from when it differs from anchorUrl (an IPFS gateway). */
  fetchedFrom?: string;
  contentType?: string;
}

export class ActionStore {
  constructor(private readonly dataDir: string) {}

  dir(key: string): string {
    return path.join(this.dataDir, "actions", key);
  }

  async saveOnchain(key: string, proposal: Proposal): Promise<void> {
    await mkdir(this.dir(key), { recursive: true });
    await writeFile(path.join(this.dir(key), "onchain.json"), JSON.stringify(proposal, null, 2) + "\n");
  }

  async saveAnchor(key: string, bytes: Uint8Array): Promise<void> {
    await mkdir(this.dir(key), { recursive: true });
    await writeFile(path.join(this.dir(key), "anchor.bin"), bytes);
  }

  async saveCheck(key: string, record: ActionCheckRecord): Promise<void> {
    await mkdir(this.dir(key), { recursive: true });
    await writeFile(path.join(this.dir(key), "check.json"), JSON.stringify(record, null, 2) + "\n");
  }

  async readCheck(key: string): Promise<ActionCheckRecord | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(key), "check.json"), "utf8")) as ActionCheckRecord;
    } catch {
      return undefined;
    }
  }

  async readOnchain(key: string): Promise<Proposal | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(key), "onchain.json"), "utf8")) as Proposal;
    } catch {
      return undefined;
    }
  }

  /** The whole /proposal_list as last ingested: proposer history and treasury sums are computed from it. */
  async saveProposalList(list: Proposal[]): Promise<void> {
    await mkdir(path.join(this.dataDir, "koios"), { recursive: true });
    await writeFile(path.join(this.dataDir, "koios", "proposal_list.json"), JSON.stringify(list, null, 2) + "\n");
  }

  async readProposalList(): Promise<Proposal[] | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.dataDir, "koios", "proposal_list.json"), "utf8")) as Proposal[];
    } catch {
      return undefined;
    }
  }

  async saveContext(key: string, context: unknown): Promise<void> {
    await mkdir(this.dir(key), { recursive: true });
    await writeFile(path.join(this.dir(key), "context.json"), JSON.stringify(context, null, 2) + "\n");
  }

  /** The committee's votes (cc.json) and the raw bytes of each rationale downloaded, verified or not (cc/<voter hex>.json). */
  async saveCommittee(key: string, record: unknown, raw: Map<string, Uint8Array>): Promise<void> {
    await mkdir(path.join(this.dir(key), "cc"), { recursive: true });
    await writeFile(path.join(this.dir(key), "cc.json"), JSON.stringify(record, null, 2) + "\n");
    for (const [voterHex, bytes] of raw) {
      if (!/^[0-9a-f]+$/.test(voterHex)) continue;
      await writeFile(path.join(this.dir(key), "cc", `${voterHex}.json`), bytes);
    }
  }

  async readCommittee<T = unknown>(key: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(key), "cc.json"), "utf8")) as T;
    } catch {
      return undefined;
    }
  }

  /**
   * The store key for what a person types: `<tx>-<ix>`, `<tx>#<ix>`, a
   * CIP-129 `gov_action1…` id, or a GovTool URL that contains one. A
   * gov_action id is looked up among the stored actions (ingest first);
   * undefined when nothing matches.
   */
  async resolveKey(input: string): Promise<string | undefined> {
    const s = input.trim();
    const pair = /^([0-9a-f]{64})[-#](\d+)$/i.exec(s);
    if (pair) return `${pair[1].toLowerCase()}-${pair[2]}`;
    const id = /gov_action1[02-9ac-hj-np-z]+/.exec(s.toLowerCase())?.[0];
    if (!id) return undefined;
    for (const key of await this.keys()) if ((await this.readOnchain(key))?.proposal_id === id) return key;
    return undefined;
  }

  async readContext<T = unknown>(key: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(key), "context.json"), "utf8")) as T;
    } catch {
      return undefined;
    }
  }

  async keys(): Promise<string[]> {
    try {
      return (await readdir(path.join(this.dataDir, "actions"))).sort();
    } catch {
      return [];
    }
  }
}

// ---------- constitution ----------

export interface ConstitutionSourceRecord {
  hash: string;
  anchorUrl: string;
  fetchedFrom?: string;
  actionKey: string;
  proposalId: string;
  enactedEpoch: number;
  guardrailsScript?: string;
  verifiedAt: string;
  bytes: number;
  sections: number;
  guardrails: number;
  splitter?: number;
}

/**
 * `data/constitution/<anchor hash>/`:
 *   constitution.md   the bytes, exactly as anchored
 *   sections.json     the split (ids analyses cite)
 *   source.json       where it came from and when it was verified
 *   current           (at data/constitution/current) the hash in force
 *
 * A new Constitution is a new directory; old analyses keep pointing at the
 * version they cited.
 */
export class ConstitutionStore {
  constructor(private readonly dataDir: string) {}

  dir(hash: string): string {
    return path.join(this.dataDir, "constitution", hash);
  }

  async save(hash: string, bytes: Uint8Array, split: unknown, source: ConstitutionSourceRecord): Promise<void> {
    await mkdir(this.dir(hash), { recursive: true });
    await writeFile(path.join(this.dir(hash), "constitution.md"), bytes);
    await writeFile(path.join(this.dir(hash), "sections.json"), JSON.stringify(split, null, 2) + "\n");
    await writeFile(path.join(this.dir(hash), "source.json"), JSON.stringify(source, null, 2) + "\n");
    await writeFile(path.join(this.dataDir, "constitution", "current"), hash + "\n");
  }

  async currentHash(): Promise<string | undefined> {
    try {
      return (await readFile(path.join(this.dataDir, "constitution", "current"), "utf8")).trim() || undefined;
    } catch {
      return undefined;
    }
  }

  async readSource(hash: string): Promise<ConstitutionSourceRecord | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(hash), "source.json"), "utf8")) as ConstitutionSourceRecord;
    } catch {
      return undefined;
    }
  }

  async readSections<T = unknown>(hash: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(hash), "sections.json"), "utf8")) as T;
    } catch {
      return undefined;
    }
  }

  async readText(hash: string): Promise<string | undefined> {
    try {
      return await readFile(path.join(this.dir(hash), "constitution.md"), "utf8");
    } catch {
      return undefined;
    }
  }
}
