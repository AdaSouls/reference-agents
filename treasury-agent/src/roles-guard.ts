import { erc20Transfer, rolesPayment, type PaymentInstruction, type RolesGuard } from "@adasouls/sdk";

/**
 * Where this agent's payments go when its owner's Safe guards them with
 * a Zodiac Roles role: ROLES_MODIFIER (the Safe's Roles Modifier) and
 * ROLE_KEY (the role the owners gave the agent's signer). Unset: the
 * agent pays from its own wallet with a plain transfer.
 */
export function rolesGuardFromEnv(env: Record<string, string | undefined> = process.env): RolesGuard | undefined {
  const rolesModifier = env.ROLES_MODIFIER?.trim();
  const roleKey = env.ROLE_KEY?.trim();
  if (!rolesModifier && !roleKey) return undefined;
  if (!rolesModifier || !roleKey) throw new Error("set both ROLES_MODIFIER and ROLE_KEY, or neither");
  return { rolesModifier, roleKey };
}

/** The transaction for an authorized payment: through the role when there is one, a plain transfer otherwise. */
export function paymentCall(payment: Readonly<PaymentInstruction>, guard?: RolesGuard) {
  return guard ? rolesPayment(payment, guard) : erc20Transfer(payment);
}

/** Why the Roles Modifier refused a call: the status of its ConditionViolation error (zodiac-modifier-roles v2). */
const VIOLATIONS: Record<number, string> = {
  1: "DelegateCallNotAllowed",
  2: "TargetAddressNotAllowed",
  3: "FunctionNotAllowed",
  4: "SendNotAllowed",
  5: "OrViolation: the payee is not one the role may pay",
  7: "ParameterNotAllowed",
  9: "ParameterGreaterThanAllowed: over the role's cap per transfer",
  17: "AllowanceExceeded: over the role's allowance for the day",
};
const ERRORS: Record<string, string> = {
  "0xd27b44a9": "ModuleTransactionFailed: the role allowed it, and the Safe's transfer failed (not enough of the token?)",
  "0xfd8e9f28": "NoMembership: the signer no longer has this role",
  "0x4a0bfec1": "NotAuthorized: the signer was never given a role on this modifier",
};

/** Reads the revert data of a refused payment. */
export function refusalReason(data: string | undefined): string {
  if (!data || data === "0x") return "reverted without a reason";
  const selector = data.slice(0, 10).toLowerCase();
  // ConditionViolation(uint8 status, bytes32 info)
  if (selector === "0xd0a9bf58") {
    const status = Number(BigInt("0x" + data.slice(10, 74)));
    return VIOLATIONS[status] ?? `ConditionViolation, status ${status}`;
  }
  return ERRORS[selector] ?? `reverted with ${selector}`;
}
