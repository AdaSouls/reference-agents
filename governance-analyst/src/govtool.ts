import { GOVTOOL_MAX_CHARS, rationaleText, type AnalysisRecord } from "./analysis.js";
import type { Facts } from "./facts.js";
import { govtoolUrl } from "./watch.js";

/**
 * `govtool.md`: everything the human needs at the moment of voting on
 * GovTool, in one page. The proposed vote, what to check first, and the
 * rationale text to paste into "Provide context about your vote" (one
 * field, at most 10000 characters; GovTool turns it into a CIP-100
 * `body.comment`). Then the steps that record the decision.
 */

/** A fence longer than any run of backticks in the text, so the block cannot be closed from inside. */
function fence(text: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

export interface GovtoolExtras {
  /** The proposer's title from the verified anchor: untrusted, already made plain text. */
  title?: string | null;
  /** Approximate end of the voting window, ISO (Koios tip); null = epoch only. */
  deadline?: string | null;
}

export function renderGovtool(record: AnalysisRecord, facts: Facts, analysisUrl: string, extras: GovtoolExtras = {}): string {
  const a = record.analysis;
  const text = rationaleText(a, analysisUrl);
  const f = fence(text);
  const warnings: string[] = [];
  if (facts.anchor.status !== "verified") {
    warnings.push(`**Anchor ${facts.anchor.status}**${facts.anchor.detail ? `: ${facts.anchor.detail}` : ""}. The document analysed may not be what the proposer committed to on chain.`);
  }
  if (a.conflictOfInterest.applies) warnings.push(`**Conflict of interest**: ${a.conflictOfInterest.reason} Apply \`policies/conflict-of-interest.md\` before voting.`);
  if (text.length > GOVTOOL_MAX_CHARS) warnings.push(`**Too long for GovTool**: ${text.length} characters, the field takes ${GOVTOOL_MAX_CHARS}. Shorten it before pasting.`);
  if (a.openQuestions.length) warnings.push(`${a.openQuestions.length} open question(s) in the analysis; read them before deciding.`);

  const title = extras.title ? extras.title.replace(/[|`*_[\]<>]/g, " ").trim() : null;
  const expires = `epoch ${facts.expiresEpoch ?? "unknown"}${extras.deadline ? ` (~${extras.deadline.slice(0, 10)}, approximate; GovTool rules)` : " (`gov watch` gives the approximate date)"}`;
  return `# Vote on GovTool · ${facts.type}${title ? ` · ${title}` : ""}

| | |
| --- | --- |
| Title | ${title ? `${title} (the proposer's, from the verified anchor)` : "unknown"} |
| Action | [${facts.actionId}](${govtoolUrl(facts.actionId)}) |
| Proposed vote | **${a.suggestedVote.vote}**, confidence ${a.suggestedVote.confidence.toFixed(2)} (the analyst's, not a decision) |
| Expires | ${expires} |
| Analysis | \`analysis.md\` here; published at ${analysisUrl} after the decision |

${warnings.length ? `## Check first\n\n${warnings.map((w) => `- ${w}`).join("\n")}\n` : ""}
## Why this vote

${a.suggestedVote.reason}

Earlier votes: ${a.pastVotes}

## Paste into "Provide context about your vote"

${text.length} of ${GOVTOOL_MAX_CHARS} characters. If you vote differently from the proposal, change the \`VOTE:\` line and the reasons before pasting.

${f}text
${text}
${f}

## Vote, then record it

1. Open the action on GovTool with the DRep wallet (Ledger), choose the vote, paste the text above.
2. Storage: "GovTool pins it to IPFS" is fine. Copy the \`ipfs://\` URL it shows.
3. Sign with the Ledger. The AI never signs.
4. Record the decision with the anchor GovTool published (it downloads it, checks the hash and signs the record):

   \`\`\`bash
   npm start -- review ${facts.key} --vote <Yes|No|Abstain> --reason "why" --anchor-url ipfs://<cid>
   \`\`\`

5. \`npm start -- publish\`, then commit in cardano-governance.
`;
}
