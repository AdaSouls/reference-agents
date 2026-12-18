import Anthropic from "@anthropic-ai/sdk";

/**
 * The one place the model is called. Injectable so tests never touch the
 * network. The key comes from ANTHROPIC_API_KEY (SDK default) and is
 * never read, printed or logged by this code.
 */
export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export interface Completer {
  readonly model: string;
  /** `history` holds earlier turns of the same exchange (a rejected answer and the reason), oldest first. */
  complete(system: string, user: string, maxTokens?: number, history?: Turn[]): Promise<string>;
}

/** The model stopped without a usable answer (declined, or ran out of tokens). Nothing is written. */
export class ModelStopped extends Error {}

export type Effort = "low" | "medium" | "high" | "max";

/**
 * Claude Opus 5.5 by default. Thinking is always on for it (adaptive) and
 * sampling parameters are rejected, so the depth is set with `effort`:
 * `high`, because this is a judgement over a long document where quality
 * matters more than cost. Streamed, so a long answer does not hit the
 * HTTP timeout. Repeatability comes from the checks on the answer, not
 * from temperature.
 */
export function anthropicCompleter(model: string, effort: Effort = "high"): Completer {
  const client = new Anthropic();
  return {
    model,
    async complete(system, user, maxTokens = 64_000, history = []) {
      const res = await client.messages
        .stream({
          model,
          max_tokens: maxTokens,
          output_config: { effort },
          system,
          messages: [{ role: "user", content: user }, ...history],
        })
        .finalMessage();
      if (res.stop_reason === "refusal") {
        const details = (res as { stop_details?: { category?: string | null; explanation?: string | null } | null }).stop_details;
        throw new ModelStopped(`the model declined (${details?.category ?? "no category"}${details?.explanation ? `: ${details.explanation}` : ""}); nothing written`);
      }
      if (res.stop_reason === "max_tokens") throw new ModelStopped(`the answer hit max_tokens (${maxTokens}) and is incomplete; nothing written`);
      return res.content
        .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
    },
  };
}
