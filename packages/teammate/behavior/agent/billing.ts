/**
 * Wakes, as the harness knows them: each wake's model calls name the wake (the
 * vault's wake id), so the harness stamps them on it by its own clock, and the
 * wake says when it finished (`crates/teammate_billing`). A spending limit
 * lets a wake that was running when the limit was reached finish.
 */
import { z } from 'zod';
import {
  type Answer,
  askHarness,
  type HarnessPorts,
  wakeHeader,
} from '../context/harness.ts';

/** The relay's path to the harness's finish route. */
const finishRoute = (wakeId: string) => `brain/teammate/wakes/${wakeId}/finish`;

/**
 * The finish route's answer: `finish` in
 * `services/agent_harness_service/src/teammates.rs` answers
 * `{ "finished": bool }`, false for a wake it never saw or already finished.
 */
export const FinishAnswer = z.object({ finished: z.boolean() });

/**
 * `env` with Claude Code told to send the wake's header on every model
 * request (`ANTHROPIC_CUSTOM_HEADERS`, one `name: value` per line).
 */
export const wakeHeaders = (
  env: Readonly<Record<string, string>>,
  wakeId: string
): Record<string, string> => {
  const given = env.ANTHROPIC_CUSTOM_HEADERS;
  return {
    ...env,
    ANTHROPIC_CUSTOM_HEADERS: [
      ...(given === undefined || given === '' ? [] : [given]),
      `${wakeHeader}: ${wakeId}`,
    ].join('\n'),
  };
};

/** What finishing came to. A wake the harness can't hear about still ends when it goes idle. */
export type Finished =
  | { readonly outcome: 'finished' }
  | { readonly outcome: 'unknown' }
  | { readonly outcome: 'refused'; readonly status: number }
  | { readonly outcome: 'unreachable'; readonly error: string }
  | { readonly outcome: 'malformed' };

/** Tell the harness the wake is done. Never throws. */
export const finishWake = (
  ports: HarnessPorts,
  wakeId: string
): Promise<Finished> =>
  ports.trace('teammate.wake.finish', async (span) => {
    span.set('agent.wake_id', wakeId);
    const answer = await askHarness(ports, finishRoute(wakeId), FinishAnswer, {
      body: {},
    });
    const finished: Finished =
      answer.outcome === 'answered'
        ? answer.value.finished
          ? { outcome: 'finished' }
          : { outcome: 'unknown' }
        : answer;
    span.set('outcome', finished.outcome);
    return finished;
  });

const budgetRoute = 'brain/teammate/budget';

/** Which limit a month is measured against (`BudgetScope`, snake_case). */
const BudgetScope = z.enum(['teammate', 'team']);

const month = {
  spentMinor: z.number().int().nonnegative(),
  // Spend is counted only in US dollars (`CURRENCY` in crates/teammate_billing).
  currency: z.literal('USD'),
  resetsOn: z.iso.date(),
};

/** At 80% of a limit or at it: that limit is always named. */
const atLimit = <State extends 'heads_up' | 'reached'>(state: State) =>
  z.object({
    state: z.literal(state),
    scope: BudgetScope,
    limitMinor: z.number().int().positive(),
    ...month,
  });

/**
 * Where the agent's month stands against its spending limits, as the
 * harness measures it (`POST /brain/teammate/budget`, `read_own_budget` in
 * services/agent_harness_service/src/teammates.rs, answering `BudgetStatus`
 * in crates/teammate_billing/src/domain/spending.rs, camelCase): the nearer
 * of its own monthly limit and its team's, its usage at API prices so far.
 */
export const MonthlyBudget = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('open'),
    scope: BudgetScope.nullable(),
    limitMinor: z.number().int().positive().nullable(),
    ...month,
  }),
  atLimit('heads_up'),
  atLimit('reached'),
]);
export type MonthlyBudget = z.infer<typeof MonthlyBudget>;

/** A month at 80% of a limit, or at it. */
export type AtLimit = Exclude<MonthlyBudget, { readonly state: 'open' }>;

/** How long a wake waits for the month's limits before going ahead. */
const budgetReadTimeoutMs = 10_000;

/** The agent's month against its limits. Never throws. */
export const readMonthlyBudget = (
  ports: HarnessPorts
): Promise<Answer<MonthlyBudget>> =>
  ports.trace('teammate.budget.read', async (span) => {
    const answer = await askHarness(ports, budgetRoute, MonthlyBudget, {
      body: {},
      timeoutMs: budgetReadTimeoutMs,
    });
    span.set('outcome', answer.outcome);
    if (answer.outcome === 'answered')
      span.set('budget.state', answer.value.state);
    return answer;
  });
