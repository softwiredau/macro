import { expect, test } from 'bun:test';
import type { Agent, WakeContext, Woke } from '@macro-inc/muppet/core/agent';
import type { Answer } from '../../context/harness.ts';
import { fixedClock, join, memoryDisk } from '../../context/test/fakes.ts';
import type { MonthlyBudget } from '../billing.ts';
import {
  budgeted,
  budgetNotice,
  budgetRefused,
  type Caps,
  capped,
  capsOf,
  defaultCaps,
  fileLedger,
  fileMonthlyTold,
  type MonthlyLimits,
  recordSpend,
} from '../budget.ts';
import { passthrough } from '../claude.ts';

const timeZone = 'America/New_York';
const directory = '/agent/state/run/budget';
const caps: Caps = { perRunUsd: 5, perDayUsd: 10 };

/** Limits under which every month is open: the daily cap's tests. */
const openMonth = (disk: ReturnType<typeof memoryDisk>): MonthlyLimits => ({
  read: async () => ({
    outcome: 'answered',
    value: {
      state: 'open',
      scope: null,
      spentMinor: 0,
      limitMinor: null,
      currency: 'USD',
      resetsOn: '2026-12-01',
    },
  }),
  told: fileMonthlyTold({ disk, join, directory }),
  tell: async () => undefined,
  log: async () => undefined,
  trace: passthrough,
});

const wakeContext = (name = 'conversations'): WakeContext => ({
  request: 'hi',
  systemPrompt: '',
  event: { name, payload: {} },
  state: {
    code: {
      catalog: '',
      script: { file: '', name: '' },
      execute: async () => ({ kind: 'failed', error: 'no', logs: '' }),
      describe: async () => '',
    },
  },
});

/** An agent that counts its wakes and reports what it spent, as Claude's `record` does. */
const setup = (start = '2026-11-09T15:00:00Z') => {
  const disk = memoryDisk();
  const clock = fixedClock(start);
  const ledger = fileLedger({ disk, join, directory });
  const record = recordSpend({ ledger, clock, timeZone });
  const woken: string[] = [];
  const inner: Agent = {
    wake: async ({ event }): Promise<Woke> => {
      woken.push(event.name);
      return { kind: 'done', reply: 'ok' };
    },
  };
  const agent = budgeted({
    agent: inner,
    ledger,
    caps,
    clock,
    timeZone,
    monthly: openMonth(disk),
  });
  return { disk, clock, ledger, record, woken, agent };
};

test('caps come from agent.json, or the documented defaults', () => {
  expect(defaultCaps).toEqual({ perRunUsd: 5, perDayUsd: 50 });
  expect(capsOf({})).toEqual(defaultCaps);
  expect(capsOf({ budgetUsdPerRun: 2, budgetUsdPerDay: 20 })).toEqual({
    perRunUsd: 2,
    perDayUsd: 20,
  });
});

test("a run's budget is the lower of its profile's and the per-run cap", () => {
  const profile = capped(
    (event: { readonly name: string }) => ({
      budgetUsd: event.name === 'schedules' ? 10 : 3,
      timeoutMs: 1,
    }),
    5
  );
  expect(profile({ name: 'schedules' })).toEqual({
    budgetUsd: 5,
    timeoutMs: 1,
  });
  expect(profile({ name: 'conversations' })).toEqual({
    budgetUsd: 3,
    timeoutMs: 1,
  });
});

test('every finished run is a line in the ledger for the owner’s day; a record with no cost is none', async () => {
  const { disk, record, ledger } = setup('2026-11-10T03:00:00Z');
  await record({ event: 'conversations', phase: 'start', session_id: 's' });
  await record({
    event: 'conversations',
    session_id: 's',
    result: 'success',
    cost_usd: 1.25,
  });
  await record({ event: 'schedules', result: 'timeout', ms: 5 });
  // 03:00 UTC is still the 9th in New York.
  const day = Temporal.PlainDate.from('2026-11-09');
  expect(await ledger.spent(day)).toBe(1.25);
  expect(disk.files.get(`${directory}/2026-11-09.jsonl`)).toBe(
    '{"at":"2026-11-10T03:00:00Z","event":"conversations","costUsd":1.25,"sessionId":"s"}\n'
  );
});

test('under the daily cap a wake goes through; at it, the wake is refused and the owner told once a day', async () => {
  const { record, woken, agent, clock } = setup();
  expect(await agent.wake(wakeContext())).toEqual({
    kind: 'done',
    reply: 'ok',
  });
  await record({ event: 'conversations', result: 'success', cost_usd: 6 });
  expect(await agent.wake(wakeContext())).toEqual({
    kind: 'done',
    reply: 'ok',
  });
  await record({ event: 'conversations', result: 'success', cost_usd: 4 });

  const first = await agent.wake(wakeContext('schedules'));
  const second = await agent.wake(wakeContext());
  expect(woken).toEqual(['conversations', 'conversations']);
  expect(first.kind).toBe('failed');
  expect(second.kind).toBe('failed');
  if (first.kind !== 'failed' || second.kind !== 'failed') return;
  expect(first.error).toStartWith('budget');
  expect(second.error).toStartWith('budget');
  const notice = budgetNotice(first.error);
  expect(notice).toContain('$10.00');
  expect(notice).toContain('budgetUsdPerDay');
  expect(budgetNotice(second.error)).toBeUndefined();
  expect(budgetNotice('timed out')).toBeUndefined();
  expect([first.error, second.error].every(budgetRefused)).toBe(true);
  expect(budgetRefused('timed out')).toBe(false);

  // The owner's next day starts with nothing spent.
  clock.advance(14 * 60 * 60_000);
  expect(await agent.wake(wakeContext())).toEqual({
    kind: 'done',
    reply: 'ok',
  });
});

test('the ledger and the notice survive a restart: a new process neither forgets the spend nor tells again', async () => {
  const { disk, record, clock } = setup();
  await record({ event: 'conversations', result: 'success', cost_usd: 11 });
  const ledger = fileLedger({ disk, join, directory });
  const first = budgeted({
    agent: { wake: async () => ({ kind: 'done', reply: '' }) },
    ledger,
    caps,
    clock,
    timeZone,
    monthly: openMonth(disk),
  });
  const refused = await first.wake(wakeContext());
  expect(refused.kind === 'failed' && budgetNotice(refused.error)).toBeTruthy();
  const again = budgeted({
    agent: { wake: async () => ({ kind: 'done', reply: '' }) },
    ledger: fileLedger({ disk, join, directory }),
    caps,
    clock,
    timeZone,
    monthly: openMonth(disk),
  });
  const later = await again.wake(wakeContext());
  expect(later.kind).toBe('failed');
  if (later.kind === 'failed')
    expect(budgetNotice(later.error)).toBeUndefined();
});

test('two wakes refused at once tell the owner once', async () => {
  const { record, agent } = setup();
  await record({ event: 'conversations', result: 'success', cost_usd: 10 });
  const both = await Promise.all([
    agent.wake(wakeContext()),
    agent.wake(wakeContext()),
  ]);
  const notices = both.flatMap((woke) =>
    woke.kind === 'failed' ? [budgetNotice(woke.error)] : []
  );
  expect(notices.filter((notice) => notice !== undefined)).toHaveLength(1);
});

test('a ledger line that does not parse is skipped, not counted', async () => {
  const { disk, ledger } = setup();
  disk.files.set(
    `${directory}/2026-11-09.jsonl`,
    'garbage\n{"at":"2026-11-09T15:00:00Z","event":"x","costUsd":2}\n'
  );
  expect(await ledger.spent(Temporal.PlainDate.from('2026-11-09'))).toBe(2);
});

/** The harness's answer about the month, as the agent reads it. */
const month = (
  state: 'heads_up' | 'reached',
  scope: 'teammate' | 'team' = 'teammate'
): MonthlyBudget => ({
  state,
  scope,
  spentMinor: state === 'reached' ? 50_000 : 40_500,
  limitMinor: 50_000,
  currency: 'USD',
  resetsOn: '2026-12-01',
});
const open: MonthlyBudget = {
  state: 'open',
  scope: 'teammate',
  spentMinor: 1_000,
  limitMinor: 50_000,
  currency: 'USD',
  resetsOn: '2026-12-01',
};

const limited = () => {
  const setup0 = setup();
  const told: string[] = [];
  const logged: object[] = [];
  const spans: Record<string, unknown>[] = [];
  let answer: Answer<MonthlyBudget> = { outcome: 'answered', value: open };
  let reachable = true;
  const agent = budgeted({
    agent: {
      wake: async ({ event }): Promise<Woke> => {
        setup0.woken.push(event.name);
        return { kind: 'done', reply: 'ok' };
      },
    },
    ledger: setup0.ledger,
    caps,
    clock: setup0.clock,
    timeZone,
    monthly: {
      read: async () => answer,
      told: fileMonthlyTold({ disk: setup0.disk, join, directory }),
      tell: async (text) => {
        if (!reachable) throw new TypeError('chat is down');
        told.push(text);
      },
      log: async (entry) => {
        logged.push(entry);
      },
      trace: (_name, run) => {
        const span: Record<string, unknown> = {};
        spans.push(span);
        return run({
          set: (key, value) => {
            span[key] = value;
          },
          traceparent: () => undefined,
        });
      },
    },
  });
  return {
    ...setup0,
    agent,
    told,
    logged,
    spans,
    set: (next: MonthlyBudget | Answer<MonthlyBudget>) => {
      answer = 'outcome' in next ? next : { outcome: 'answered', value: next };
    },
    chat: (up: boolean) => {
      reachable = up;
    },
  };
};

test('at 80% of a monthly limit the agent tells its owner once, in its own words, and keeps working', async () => {
  const { agent, told, woken, set, chat, logged, spans, disk } = limited();
  set(month('heads_up'));
  chat(false);
  expect((await agent.wake(wakeContext())).kind).toBe('done');
  expect(told).toEqual([]);
  // The line that didn't send is logged, and the check says so.
  expect(logged).toEqual([
    { monthly_budget_line: 'heads_up', outcome: 'failed', error: 'TypeError' },
  ]);
  expect(spans[0]).toEqual({
    'budget.read': 'answered',
    'budget.state': 'heads_up',
    'budget.scope': 'teammate',
    'budget.told': 'failed',
  });
  chat(true);
  await agent.wake(wakeContext());
  await agent.wake(wakeContext());
  expect(told).toEqual([
    "I'm at 80% of this month's limit ($405.00 of $500.00). I'll keep working; if I reach it, I'll finish what I'm on and hold new work until December 1, or until the limit is raised in Costs.",
  ]);
  expect(spans[2]?.['budget.told']).toBe('already');
  expect(woken).toHaveLength(3);
  // What it told is bookkeeping in the budget's run bucket.
  expect(
    JSON.parse((await disk.read(`${directory}/told-monthly`)) ?? '')
  ).toEqual({ resetsOn: '2026-12-01', scope: 'teammate', state: 'heads_up' });
});

test('at a monthly limit no new wake starts, and the owner hears it once', async () => {
  const { agent, woken, told, set, chat, logged, disk } = limited();
  set(month('reached', 'team'));
  chat(false);
  const first = await agent.wake(wakeContext());
  chat(true);
  const again = await agent.wake(wakeContext());
  await agent.wake(wakeContext());
  expect(woken).toEqual([]);
  if (first.kind !== 'failed' || again.kind !== 'failed')
    throw new Error('expected refusals');
  // Refused quietly: the owner hears it from the agent's own line, sent
  // again after the chat was down, then never again.
  expect(budgetRefused(first.error)).toBe(true);
  expect(budgetNotice(first.error)).toBeUndefined();
  expect(told).toEqual([
    "I've reached the team's monthly limit for agents of $500.00. I finished what I was working on; new asks wait until December 1, or until the limit is raised in Costs.",
  ]);
  // Raised: work goes on, what it told is gone, and reaching it again is
  // news again.
  set(open);
  expect((await agent.wake(wakeContext())).kind).toBe('done');
  expect(await disk.read(`${directory}/told-monthly`)).toBeUndefined();
  set(month('reached', 'team'));
  await agent.wake(wakeContext());
  expect(told).toHaveLength(2);
  // Unreadable: logged, and the harness's own cap still holds.
  set({ outcome: 'refused', status: 503 });
  expect((await agent.wake(wakeContext())).kind).toBe('done');
  expect(logged.at(-1)).toEqual({
    monthly_budget: 'unread',
    outcome: 'refused',
    status: 503,
  });
});
