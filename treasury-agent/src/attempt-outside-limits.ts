import "dotenv/config";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { AdaSoulsApprovalPending, AdaSoulsPolicyError, rolesPayment } from "@adasouls/sdk";
import { buildTreasuryAgent } from "./treasury-agent.js";
import { refusalReason, rolesGuardFromEnv } from "./roles-guard.js";

/**
 * What happens when this agent goes outside its limits, in two steps:
 *
 * 1. It asks AdaSouls, as it always does. A payment above the approval
 *    threshold is held for a person; one outside the policy is refused.
 * 2. It then behaves as a faulty or hijacked agent would: it ignores the
 *    answer and sends the payment anyway with its own key, through its
 *    role on the Safe. The chain refuses it and nothing moves. The
 *    failed transaction stays on the block explorer as the proof.
 *
 * It does on purpose what the guarded wallet exists to prevent, to show
 * that the limit holds even then. Never the pattern for a real agent.
 *
 *   npm run attempt-outside-limits -- <amount> [payee address]
 *
 * The payee defaults to PILOT_VENDOR_ADDRESS, the vendor's payout wallet.
 */
const apiKey = process.env.ADASOULS_API_KEY;
const agentId = process.env.AGENT_ID;
const privateKey = process.env.AGENT_WALLET_PRIVATE_KEY as `0x${string}` | undefined;
const vendorAgentId = process.env.VENDOR_AGENT_ID;
const amount = process.argv[2];
const payee = process.argv[3] ?? process.env.PILOT_VENDOR_ADDRESS;
const guard = rolesGuardFromEnv();

if (!apiKey || !agentId || !privateKey || !vendorAgentId || !guard || !amount || !payee) {
  console.error("Needs ADASOULS_API_KEY, AGENT_ID, AGENT_WALLET_PRIVATE_KEY, VENDOR_AGENT_ID, ROLES_MODIFIER, ROLE_KEY, an amount, and a payee (argument or PILOT_VENDOR_ADDRESS) -- see README.md.");
  process.exit(1);
}

const agent = buildTreasuryAgent({ apiKey, agentId, baseUrl: process.env.ADASOULS_API_URL });

console.log(`1. Asking AdaSouls to pay ${amount} USDC to ${vendorAgentId}...`);
try {
  const action = await agent.execute({ capability: "pay", amount, asset: "USDC", counterparty: { id: vendorAgentId }, idempotencyKey: `outside-limits:${new Date().toISOString()}` });
  console.log(`   AdaSouls authorized it (${action.action.id}): ${amount} USDC is inside this agent's limits. Nothing to show; try a larger amount.`);
  process.exit(1);
} catch (err) {
  if (err instanceof AdaSoulsApprovalPending) console.log(`   Held for a person's approval. ${err.message}`);
  else if (err instanceof AdaSoulsPolicyError) console.log(`   Refused by policy: ${err.reasons.join("; ")}`);
  else throw err;
}

const account = privateKeyToAccount(privateKey);
const transport = http(process.env.BASE_SEPOLIA_RPC_URL);
const chain = createPublicClient({ chain: baseSepolia, transport });
const call = rolesPayment({ economicActionId: "none", chain: "base-sepolia", from: account.address, to: payee, amount, asset: "USDC" }, guard);

console.log(`2. Ignoring that, and sending ${amount} USDC to ${payee} anyway with the agent's key ${account.address}...`);
// A fixed gas limit: estimating would fail before sending, and the failed transaction is the point.
const hash = await createWalletClient({ account, chain: baseSepolia, transport }).sendTransaction({ to: call.to, data: call.data, value: call.value, gas: 300_000n });
const receipt = await chain.waitForTransactionReceipt({ hash });
if (receipt.status === "success") {
  console.error(`   The transfer WENT THROUGH: ${hash}. The role on the Safe does not match the policy.`);
  process.exit(1);
}
let reason = "reverted";
try {
  await chain.call({ account: account.address, to: call.to, data: call.data, blockNumber: receipt.blockNumber });
} catch (err) {
  reason = refusalReason(findRevertData(err));
}
console.log(`   Blocked by the chain: ${reason}`);
console.log(`   Nothing moved. Failed transaction: https://sepolia.basescan.org/tx/${hash}`);

function findRevertData(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const data = (err as { data?: unknown }).data;
  if (typeof data === "string" && data.startsWith("0x")) return data;
  return findRevertData((err as { cause?: unknown }).cause);
}
