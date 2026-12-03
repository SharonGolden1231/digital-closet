// Hard cost cap per item for the reference lookup (Brief B section 1).
// Every paid call asks the budget first; when a call would pass the cap the
// pipeline stops and finishes with what it found (capHit names the cap).

import { MODEL_PRICES, MODEL_PRICES_CHECKED, costUsd } from "../label-prompt.js";

// Raised from 5 on 2026-12-03 so rule 9 (brand-site read) and search 2 can
// both run.
export const MAX_CREDITS_PER_ITEM = 6;
export const MAX_MODEL_CALLS_PER_ITEM = 2;
// Function limit is 30 s (vercel.json). 22 s leaves room for sign-in checks
// and the result writes, which run outside this budget (eval 2026-11-30:
// up to 28 s end to end with 25 s here).
export const TIME_BUDGET_MS = 22_000;

// Firecrawl credits per call (pricing page, checked 2026-11-30):
// search = 2 credits per 10 results, plain page read = 1 credit.
export const CREDITS_SEARCH_10 = 2;
export const CREDITS_PAGE_READ = 1;

// USD per Firecrawl credit, checked 2026-11-30 on firecrawl.dev/pricing.
// Highest per-credit price of the paid plans (Hobby extra credits: 1,000 per
// $5), so logged costs are never lower than the real ones. Hobby monthly is
// $19 / 5,000 = $0.0038; Standard is lower.
export const FIRECRAWL_USD_PER_CREDIT = 0.005;
export const FIRECRAWL_PRICE_CHECKED = "2026-11-30";

export const LOOKUP_MODEL = "claude-haiku-5-5";
export { MODEL_PRICES_CHECKED };

// Which cap stopped the lookup (false = none). "time" is set when the time
// budget ran out and the lookup finished with what it had found.
export type CapHit = false | "credits" | "model_calls" | "time";

export class Budget {
  credits = 0;
  modelCalls = 0;
  costUsd = 0;
  // Model tokens over every call of this item (cost check, logged).
  inputTokens = 0;
  outputTokens = 0;
  capHit: CapHit = false;
  readonly startedAt: number;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.startedAt = now();
  }

  // True if `n` more credits fit under the cap. A refusal marks the cap hit.
  canSpendCredits(n: number): boolean {
    if (this.credits + n > MAX_CREDITS_PER_ITEM) {
      if (!this.capHit) this.capHit = "credits";
      return false;
    }
    return true;
  }

  // Records credits actually charged (Firecrawl's creditsUsed when it reports
  // it, otherwise the planned amount). Returns the cost in USD.
  addCredits(n: number): number {
    this.credits += n;
    const usd = n * FIRECRAWL_USD_PER_CREDIT;
    this.costUsd += usd;
    return usd;
  }

  canCallModel(): boolean {
    if (this.modelCalls + 1 > MAX_MODEL_CALLS_PER_ITEM) {
      if (!this.capHit) this.capHit = "model_calls";
      return false;
    }
    return true;
  }

  addModelCall(model: string, inputTokens: number, outputTokens: number): number {
    this.modelCalls += 1;
    this.inputTokens += inputTokens;
    this.outputTokens += outputTokens;
    const usd = MODEL_PRICES[model] ? costUsd(model, inputTokens, outputTokens) : 0;
    this.costUsd += usd;
    return usd;
  }

  elapsedMs(): number {
    return this.now() - this.startedAt;
  }

  msLeft(): number {
    return Math.max(0, TIME_BUDGET_MS - this.elapsedMs());
  }

  expired(): boolean {
    return this.msLeft() <= 0;
  }
}

// Thrown when the internal time budget runs out. The lookup then finishes
// with the best candidate found so far (cap_hit "time"); only when there is
// none yet does the endpoint answer 202 and leave review_status 'searching'.
export class LookupTimeout extends Error {
  constructor() {
    super("lookup time budget used up");
    this.name = "LookupTimeout";
  }
}

// A fetch timeout that never runs past the item's time budget.
export function stepTimeoutMs(budget: Budget, capMs: number): number {
  const left = budget.msLeft();
  if (left <= 0) throw new LookupTimeout();
  return Math.min(capMs, left);
}
