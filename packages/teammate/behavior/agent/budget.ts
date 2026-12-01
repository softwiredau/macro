/**
 * What the agent may spend: a cap on each run, and a cap on each of its
 * owner's days. Every finished run's cost goes in a ledger on disk, so a
 * restart forgets nothing, and once a day's spend reaches the cap no wake
 * starts until the owner's next day. The owner is told once that day.
 *
 * The daily cap is checked before a wake, against runs that have finished, so
 * a day can end over its cap by at most what the runs in flight spend, each
 * held to the per-run cap. A run that times out reports no cost and is not in
 * the ledger.
 *
 * Macro also holds the agent to monthly spending limits, its own and its
 * team's, measured by the harness on its usage at API prices. The agent says so itself,
 * in its owner's DM, once each: at 80% of a limit, and when one is reached.
 * At a limit the work in hand finishes (the harness lets a running wake go
 * on) and no new wake starts until the month resets or a limit is raised.
 */
import type { Agent, Woke } from '@macro-inc/muppet/core/agent';
import { type Clock, isoText } from '@macro-inc/muppet/utilities/time';
import { z } from 'zod';
import { type Disk, jsonLine, parseLines } from '../context/disk.ts';
import { type Answer, failure } from '../context/harness.ts';
import type { AtLimit, MonthlyBudget } from './billing.ts';
import type { Trace } from './claude.ts';

export type Caps = {
  /** No run spends more than this, whatever its profile allows. */
  readonly perRunUsd: number;
  /** Once the owner's day has spent this, nothing wakes until the next day. */
  readonly perDayUsd: number;
};

/** The caps when `agent.json` doesn't set them. */
export const defaultCaps: Caps = { perRunUsd: 5, perDayUsd: 50 };

/** The caps `agent.json` sets, or the defaults. */
export const capsOf = (settings: {
  readonly budgetUsdPerRun?: number | undefined;
  readonly budgetUsdPerDay?: number | undefined;
}): Caps => ({
  perRunUsd: settings.budgetUsdPerRun ?? defaultCaps.perRunUsd,
  perDayUsd: settings.budgetUsdPerDay ?? defaultCaps.perDayUsd,
});

/** A profile whose runs never spend more than `perRunUsd`. */
export const capped =
  <Event, Limits extends { readonly budgetUsd: number }>(
    profile: (event: Event) => Limits,
    perRunUsd: number
  ) =>
  (event: Event): Limits => {
    const limits = profile(event);
    return { ...limits, budgetUsd: Math.min(limits.budgetUsd, perRunUsd) };
  };

/** One finished run in the ledger. */
export const Spend = z.object({
  at: z.string(),
  event: z.string(),
  costUsd: z.number().nonnegative(),
  sessionId: z.string().optional(),
});
export type Spend = z.infer<typeof Spend>;

export type Ledger = {
  readonly add: (day: Temporal.PlainDate, spend: Spend) => Promise<void>;
  /** What the runs of that day spent, in USD. */
  readonly spent: (day: Temporal.PlainDate) => Promise<number>;
  /** The last day the owner was told its cap was reached, so a restart doesn't tell them again. */
  readonly told: {
    readonly read: () => Promise<string | undefined>;
    readonly write: (day: Temporal.PlainDate) => Promise<void>;
  };
};

const toldFile = 'told';
const dayFile = (day: Temporal.PlainDate): string => `${day.toString()}.jsonl`;

/** The ledger as files in `directory`: one JSON Lines file per day, appended to and never rewritten. */
export const fileLedger = ({
  disk,
  join,
  directory,
}: {
  readonly disk: Pick<Disk, 'read' | 'write' | 'append'>;
  readonly join: (...parts: readonly string[]) => string;
  readonly directory: string;
}): Ledger => ({
  add: (day, spend) =>
    disk.append(join(directory, dayFile(day)), jsonLine(spend)),
  spent: async (day) =>
    parseLines(Spend, await disk.read(join(directory, dayFile(day)))).reduce(
      (sum, { costUsd }) => sum + costUsd,
      0
    ),
  told: {
    read: async () =>
      (await disk.read(join(directory, toldFile)))?.trim() || undefined,
    write: (day) =>
      disk.write(join(directory, toldFile), `${day.toString()}\n`),
  },
});

/** The owner's calendar day at `now`. */
const dayAt = (now: Temporal.Instant, timeZone: string): Temporal.PlainDate =>
  now.toZonedDateTimeISO(timeZone).toPlainDate();

/** What Claude's `record` reports when a run ends; anything else it records is not a spend. */
const Finished = z.object({
  event: z.string(),
  session_id: z.string().optional(),
  cost_usd: z.number().nonnegative(),
});

/** A `record` for the agent: each finished run with a cost becomes a line in the ledger. */
export const recordSpend =
  ({
    ledger,
    clock,
    timeZone,
  }: {
    readonly ledger: Pick<Ledger, 'add'>;
    readonly clock: Pick<Clock, 'now'>;
    readonly timeZone: string;
  }) =>
  async (entry: object): Promise<void> => {
    const finished = Finished.safeParse(entry);
    if (!finished.success) return;
    const now = clock.now();
    const { event, session_id: sessionId, cost_usd: costUsd } = finished.data;
    await ledger.add(dayAt(now, timeZone), {
      at: isoText(now),
      event,
      costUsd,
      ...(sessionId === undefined ? {} : { sessionId }),
    });
  };

/** How a refused wake's error starts: the first of the day, which is the one to tell the owner, and the rest. */
const noticePrefix = 'budget: ';
const repeatPrefix = 'budget (already told): ';

const dollars = (usd: number): string => `$${usd.toFixed(2)}`;

/** Whether a wake's error is the budget refusing it: the wake never ran. */
export const budgetRefused = (error: string): boolean =>
  error.startsWith(noticePrefix) || error.startsWith(repeatPrefix);

/** The line for the owner when a wake was refused for the first time today, or undefined for any other failure. */
export const budgetNotice = (error: string): string | undefined =>
  error.startsWith(noticePrefix) ? error.slice(noticePrefix.length) : undefined;

/** What the owner was last told of a month's limits: one line, once. */
export const Told = z.object({
  resetsOn: z.iso.date(),
  scope: z.enum(['teammate', 'team']),
  state: z.enum(['heads_up', 'reached']),
});
export type Told = z.infer<typeof Told>;

/** The monthly limits, as the agent reads and reports them. */
export type MonthlyLimits = {
  /** The month against its limits, as the harness answers. */
  readonly read: () => Promise<Answer<MonthlyBudget>>;
  /** What the owner was last told, so a restart doesn't tell them again; none once under the limits again. */
  readonly told: {
    readonly read: () => Promise<Told | undefined>;
    readonly write: (told: Told) => Promise<void>;
    readonly clear: () => Promise<void>;
  };
  /** Say something in the owner's DM. */
  readonly tell: (text: string) => Promise<void>;
  /** Where a failure to read the month or send a line is logged. */
  readonly log: (entry: object) => Promise<void>;
  /** Spans: the check records its outcome, never the line. */
  readonly trace: Trace;
};

/** The file the monthly limits' `told` is kept in, beside the daily cap's. */
const monthlyToldFile = 'told-monthly';

/** `told` as a file in `directory` (the budget's `run` bucket): bookkeeping, like the daily cap's. */
export const fileMonthlyTold = ({
  disk,
  join,
  directory,
}: {
  readonly disk: Pick<Disk, 'read' | 'write' | 'remove'>;
  readonly join: (...parts: readonly string[]) => string;
  readonly directory: string;
}): MonthlyLimits['told'] => {
  const path = join(directory, monthlyToldFile);
  return {
    read: async () => parseLines(Told, await disk.read(path)).at(-1),
    write: (told) => disk.write(path, jsonLine(told)),
    clear: () => disk.remove(path),
  };
};

/** How long a wake waits for a limit's line to send before going on. */
const tellTimeoutMs = 10_000;

/** How sending a line went: sent, failed, or out of time. */
type Sending =
  | { readonly outcome: 'sent' }
  | { readonly outcome: 'failed'; readonly error: string }
  | { readonly outcome: 'timed_out' };

/** `sending`, waited on for at most `ms`. */
const within = (ms: number, sending: Promise<void>): Promise<Sending> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ outcome: 'timed_out' }), ms);
    sending.then(
      () => {
        clearTimeout(timer);
        resolve({ outcome: 'sent' });
      },
      (error: unknown) => {
        clearTimeout(timer);
        resolve({
          outcome: 'failed',
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    );
  });

/** US cents as the owner reads them; spend is only ever in US dollars. */
const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});
const money = (cents: number): string => usd.format(cents / 100);

const resetDay = (resetsOn: string): string =>
  Temporal.PlainDate.from(resetsOn).toLocaleString('en-US', {
    month: 'long',
    day: 'numeric',
  });

/** Whose limit it is, as the agent says it. */
const limitName = (budget: AtLimit): string =>
  budget.scope === 'team'
    ? "the team's monthly limit for agents"
    : "this month's limit";

/** The agent's line to its owner at 80% of a limit. */
export const headsUpLine = (budget: AtLimit): string =>
  `I'm at 80% of ${limitName(budget)} (${money(budget.spentMinor)} of ${money(budget.limitMinor)}). I'll keep working; if I reach it, I'll finish what I'm on and hold new work until ${resetDay(budget.resetsOn)}, or until the limit is raised in Costs.`;

/** The agent's line to its owner when a limit is reached. */
export const reachedLine = (budget: AtLimit): string =>
  `I've reached ${limitName(budget)} of ${money(budget.limitMinor)}. I finished what I was working on; new asks wait until ${resetDay(budget.resetsOn)}, or until the limit is raised in Costs.`;

/** What telling the owner of `budget` is kept as. */
const toldOf = (budget: AtLimit): Told => ({
  resetsOn: budget.resetsOn,
  scope: budget.scope,
  state: budget.state,
});
const sameTold = (a: Told | undefined, b: Told): boolean =>
  a !== undefined &&
  a.resetsOn === b.resetsOn &&
  a.scope === b.scope &&
  a.state === b.state;

/**
 * The agent, held to the daily cap and its monthly limits. A wake on a day
 * that has spent the cap, or in a month at a limit, isn't started: it fails,
 * so the runtime fires `hooks.failed`; only the daily cap's first failure of
 * the day carries a `budgetNotice`. The monthly limits' lines go to the
 * owner directly, once each: at 80% (the wake goes ahead) and at the limit.
 */
export const budgeted = ({
  agent,
  ledger,
  caps,
  clock,
  timeZone,
  monthly,
}: {
  readonly agent: Agent;
  readonly ledger: Ledger;
  readonly caps: Pick<Caps, 'perDayUsd'>;
  readonly clock: Pick<Clock, 'now'>;
  readonly timeZone: string;
  readonly monthly: MonthlyLimits;
}): Agent => {
  // One check at a time, so two wakes refused together don't both tell the owner.
  let checking: Promise<unknown> = Promise.resolve();
  const monthlyRefusal = (): Promise<Woke | undefined> =>
    monthly.trace('teammate.budget.check', async (span) => {
      const read = await monthly.read();
      span.set('budget.read', read.outcome);
      if (read.outcome !== 'answered') {
        // The harness's own cap still holds; the wake goes ahead.
        await monthly.log({ monthly_budget: 'unread', ...failure(read) });
        return undefined;
      }
      const budget = read.value;
      span.set('budget.state', budget.state);
      const told = await monthly.told.read();
      if (budget.state === 'open') {
        // Under its limits again (raised, or a new month): the next 80% or
        // limit is news.
        if (told !== undefined) await monthly.told.clear();
        return undefined;
      }
      span.set('budget.scope', budget.scope);
      const now = toldOf(budget);
      if (sameTold(told, now)) span.set('budget.told', 'already');
      else {
        // Told first, kept after: a line that didn't send in time is tried
        // again on the next wake. It never holds a wake up for long.
        const line =
          budget.state === 'heads_up'
            ? headsUpLine(budget)
            : reachedLine(budget);
        const sent = await within(tellTimeoutMs, monthly.tell(line));
        span.set('budget.told', sent.outcome);
        if (sent.outcome === 'sent') await monthly.told.write(now);
        else await monthly.log({ monthly_budget_line: budget.state, ...sent });
      }
      if (budget.state === 'heads_up') return undefined;
      // At a limit no new wake starts; the owner hears it from the line
      // above, so the refusal itself is quiet.
      return {
        kind: 'failed',
        error: `${repeatPrefix}${reachedLine(budget)}`,
      };
    });
  const refusal = async (): Promise<Woke | undefined> => {
    const day = dayAt(clock.now(), timeZone);
    const spent = await ledger.spent(day);
    if (spent < caps.perDayUsd) return monthlyRefusal();
    const why = `I've spent ${dollars(spent)} today, which reaches my daily cap of ${dollars(caps.perDayUsd)} (budgetUsdPerDay in agent.json), so I won't wake again until midnight (${timeZone}).`;
    if ((await ledger.told.read()) === day.toString())
      return { kind: 'failed', error: `${repeatPrefix}${why}` };
    await ledger.told.write(day);
    return { kind: 'failed', error: `${noticePrefix}${why}` };
  };
  return {
    wake: async (wake) => {
      const decided = checking.then(refusal);
      checking = decided.catch(() => undefined);
      return (await decided) ?? agent.wake(wake);
    },
  };
};
