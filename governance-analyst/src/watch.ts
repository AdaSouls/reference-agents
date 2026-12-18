import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fetchHistory, type DrepHistory, type DrepStore } from "./drep.js";
import { actionKey, endOfEpoch, isOpen, type KoiosClient, type Proposal } from "./koios.js";
import type { ActionStore } from "./store.js";

/**
 * `gov watch`: what needs the human's attention today.
 *  - actions that are new since the last run (data/watch.json remembers what was seen),
 *  - actions whose voting window closes within `days` (7 by default),
 * each with whether the DRep already voted, and whether there is an
 * analysis and a decision. Reads Koios only; downloads no anchor (that is
 * `gov ingest`, whose verified anchors give the title when Koios has none),
 * writes only data/watch.json and the DRep history.
 */

export interface WatchItem {
  key: string;
  proposalId: string;
  type: string;
  /** The proposer's title: untrusted text, shown as data, trimmed. */
  title: string | null;
  /** Where the title came from: Koios metadata, or the anchor `gov ingest` downloaded and verified. */
  titleFrom: "koios" | "anchor" | null;
  expiresEpoch: number | null;
  /** End of the last epoch it can be voted in, ISO; approximate (see endOfEpoch). */
  deadline: string | null;
  daysLeft: number | null;
  isNew: boolean;
  expiringSoon: boolean;
  /** The DRep's vote on record, or null; undefined when no DRep is configured. */
  drepVote?: "Yes" | "No" | "Abstain" | null;
  analysed: boolean;
  decided: boolean;
  govtoolUrl: string;
}

export interface WatchReport {
  checkedAt: string;
  epoch: number;
  drepId: string | null;
  open: number;
  items: WatchItem[];
  /** New, or expiring soon without a DRep vote: worth a message. */
  needsAttention: boolean;
}

export interface WatchOptions {
  drep?: { id: string; store: DrepStore };
  days?: number;
  now?: () => Date;
}

interface WatchState {
  seen: string[];
  lastRunAt: string;
}

export const govtoolUrl = (proposalId: string) => `https://gov.tools/governance_actions/${proposalId}`;

/** A proposer-controlled string reduced to one plain line: no control characters, no markup, bounded. */
export function plainTitle(raw: unknown, max = 120): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ").replace(/[<>`]/g, "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function bodyTitle(doc: unknown): string | null {
  return plainTitle((doc as { body?: { title?: unknown } } | null | undefined)?.body?.title);
}

/**
 * Koios's parsed metadata first. When Koios has none (it could not fetch or
 * parse the anchor), the anchor `gov ingest` stored, but only if its hash
 * verified: an unverified file is not the proposer's.
 */
async function titleOf(p: Proposal, store: ActionStore, key: string): Promise<Pick<WatchItem, "title" | "titleFrom">> {
  const fromKoios = bodyTitle(p.meta_json);
  if (fromKoios) return { title: fromKoios, titleFrom: "koios" };
  if ((await store.readCheck(key))?.anchor.status !== "verified") return { title: null, titleFrom: null };
  try {
    const fromAnchor = bodyTitle(JSON.parse(await readFile(path.join(store.dir(key), "anchor.bin"), "utf8")));
    return fromAnchor ? { title: fromAnchor, titleFrom: "anchor" } : { title: null, titleFrom: null };
  } catch {
    return { title: null, titleFrom: null };
  }
}

export async function watch(koios: KoiosClient, store: ActionStore, dataDir: string, options: WatchOptions = {}): Promise<WatchReport> {
  const now = (options.now ?? (() => new Date()))();
  const days = options.days ?? 7;
  const [proposals, tip] = await Promise.all([koios.proposalList(), koios.tip()]);
  let history: DrepHistory | undefined;
  if (options.drep) {
    history = await fetchHistory(koios, options.drep.id, proposals, now);
    await options.drep.store.save(history);
  }
  const voteOf = new Map(history?.votes.map((v) => [v.key, v.vote]) ?? []);

  const stateFile = path.join(dataDir, "watch.json");
  const state = await readState(stateFile);
  const seen = new Set(state?.seen ?? []);

  const items: WatchItem[] = [];
  for (const p of proposals.filter(isOpen)) {
    const key = actionKey(p);
    const expiresEpoch = p.expiration ?? null;
    const deadlineSec = expiresEpoch != null ? endOfEpoch(expiresEpoch, tip) : null;
    const daysLeft = deadlineSec != null ? Math.round(((deadlineSec * 1000 - now.getTime()) / 86_400_000) * 10) / 10 : null;
    items.push({
      key,
      proposalId: p.proposal_id,
      type: p.proposal_type,
      ...(await titleOf(p, store, key)),
      expiresEpoch,
      deadline: deadlineSec != null ? new Date(deadlineSec * 1000).toISOString() : null,
      daysLeft,
      isNew: !seen.has(key),
      expiringSoon: daysLeft != null && daysLeft <= days,
      drepVote: options.drep ? (voteOf.get(key) ?? null) : undefined,
      analysed: await exists(path.join(store.dir(key), "analysis.json")),
      decided: await exists(path.join(store.dir(key), "decision.json")),
      govtoolUrl: govtoolUrl(p.proposal_id),
    });
  }
  // Soonest deadline first; actions without one last.
  items.sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));

  await mkdir(dataDir, { recursive: true });
  const nextState: WatchState = { seen: [...new Set([...seen, ...items.map((i) => i.key)])].sort(), lastRunAt: now.toISOString() };
  await writeFile(stateFile, JSON.stringify(nextState, null, 2) + "\n");

  return {
    checkedAt: now.toISOString(),
    epoch: tip.epoch_no,
    drepId: options.drep?.id ?? null,
    open: items.length,
    items,
    needsAttention: items.some((i) => i.isNew || (i.expiringSoon && !i.drepVote)),
  };
}

export function renderWatch(report: WatchReport, days = 7): string {
  const line = (i: WatchItem) => {
    const when = i.deadline ? `vence ~${i.deadline.slice(0, 10)} (${i.daysLeft} d, época ${i.expiresEpoch})` : "sin vencimiento conocido";
    const vote = i.drepVote === undefined ? "" : i.drepVote ? `  DRep votó ${i.drepVote}` : "  DRep sin voto";
    const state = i.decided ? "  decidido" : i.analysed ? "  analizado" : "";
    return `- ${i.type} ${i.key}${i.title ? `  «${i.title}»` : "  (sin título todavía: Koios no lo trae y el anchor no está descargado; corré gov ingest y volvé a correr gov watch)"}\n  ${when}${vote}${state}\n  ${i.govtoolUrl}`;
  };
  const fresh = report.items.filter((i) => i.isNew);
  const expiring = report.items.filter((i) => i.expiringSoon);
  const out = [`Época ${report.epoch} · ${report.open} acciones abiertas · ${report.checkedAt}`];
  out.push("", `Nuevas desde la última corrida (${fresh.length}):`, ...(fresh.length ? fresh.map(line) : ["- ninguna"]));
  out.push("", `Vencen en ${days} días o menos (${expiring.length}):`, ...(expiring.length ? expiring.map(line) : ["- ninguna"]));
  if (report.drepId === null) out.push("", "DREP_ID no configurado: no sé qué acciones ya votó el DRep.");
  out.push("", "Fechas aproximadas (fin de la época de vencimiento según Koios); GovTool manda.");
  return out.join("\n");
}

async function readState(file: string): Promise<WatchState | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as WatchState;
  } catch {
    return undefined;
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}
