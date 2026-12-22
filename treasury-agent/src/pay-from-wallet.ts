import "dotenv/config";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { AdaSoulsApprovalPending, AdaSoulsPolicyError } from "@adasouls/sdk";
import { buildTreasuryAgent } from "./treasury-agent.js";
import { buildGuardedTreasury, payVendorFromWallet } from "./guarded-treasury.js";
import { paymentCall, rolesGuardFromEnv } from "./roles-guard.js";

/**
 * The treasury agent paying a vendor in Base Sepolia USDC. Safe to run
 * again with the same PAYMENT_RUN_ID after it stops at any point: the
 * payment record in PAYMENTS_DIR keeps it from paying twice.
 *
 * With ROLES_MODIFIER and ROLE_KEY set, the agent's work wallet is its
 * owner's Safe: its key only sends the payment through the Safe's Roles
 * Modifier, and the chain refuses anything outside the role. Without
 * them it pays from its own wallet with a plain transfer.
 *
 *   npm run pay-from-wallet -- [amount]      default: PAYMENT_AMOUNT, else 500
 */
const apiKey = process.env.ADASOULS_API_KEY;
const agentId = process.env.AGENT_ID;
const privateKey = process.env.AGENT_WALLET_PRIVATE_KEY as `0x${string}` | undefined;
const vendorAgentId = process.env.VENDOR_AGENT_ID ?? "agent_demo_vendor";
const paymentsDir = process.env.PAYMENTS_DIR ?? ".adasouls/payments";
const amount = process.argv[2] ?? process.env.PAYMENT_AMOUNT ?? "500";
const runId = process.env.PAYMENT_RUN_ID ?? new Date().toISOString().slice(0, 10);

if (!apiKey || !agentId || !privateKey) {
  console.error("ADASOULS_API_KEY, AGENT_ID and AGENT_WALLET_PRIVATE_KEY are required -- see README.md.");
  process.exit(1);
}

const guard = rolesGuardFromEnv();
const account = privateKeyToAccount(privateKey);
const signer = createWalletClient({ account, chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC_URL) });

const agent = buildTreasuryAgent({ apiKey, agentId, baseUrl: process.env.ADASOULS_API_URL });
// The signer is used here and nowhere else: the agent's code only ever sees the guarded wallet.
const wallet = buildGuardedTreasury(agent, {
  send: async (payment) => {
    const call = paymentCall(payment, guard);
    return signer.sendTransaction({ to: call.to, data: call.data, value: call.value });
  },
  paymentsDir,
});

console.log(`Treasury Agent (${agentId}) paying ${amount} USDC to ${vendorAgentId}, signer ${account.address}${guard ? `, through the role "${guard.roleKey}" on ${guard.rolesModifier}` : ""}, run "${runId}"...`);
try {
  const paid = await payVendorFromWallet(wallet, vendorAgentId, runId, amount);
  console.log(`EconomicAction ${paid.action.id}: ${paid.action.status}, tx ${paid.txHash}`);
} catch (err) {
  if (err instanceof AdaSoulsApprovalPending) {
    console.log(`Held: this payment needs a person's approval. Nothing was sent. ${err.message}`);
    process.exit(2);
  }
  if (err instanceof AdaSoulsPolicyError) {
    console.log(`Refused by policy. Nothing was sent. ${err.reasons.join("; ")}`);
    process.exit(3);
  }
  throw err;
}
