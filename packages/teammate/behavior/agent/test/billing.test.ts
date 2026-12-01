import { expect, test } from 'bun:test';
import type { HarnessPorts } from '../../context/harness.ts';
import {
  FinishAnswer,
  finishWake,
  MonthlyBudget,
  readMonthlyBudget,
  wakeHeaders,
} from '../billing.ts';

const relayed = (answer: (request: Request) => Response) => {
  const sent: Request[] = [];
  const spans: Record<string, unknown>[] = [];
  const relay: HarnessPorts = {
    relay: async () => ({ url: 'http://relay/', token: 'capability' }),
    fetch: async (request: Request) => {
      sent.push(request);
      return answer(request);
    },
    trace: (name, run) => {
      const span: Record<string, unknown> = { name };
      spans.push(span);
      return run({
        set: (key, value) => {
          span[key] = value;
        },
        traceparent: () => undefined,
      });
    },
  };
  return { sent, spans, relay };
};

test('wake headers keep the headers given', () => {
  expect(
    wakeHeaders({ PATH: '/bin', ANTHROPIC_CUSTOM_HEADERS: 'x-one: 1' }, 'w')
  ).toEqual({
    PATH: '/bin',
    ANTHROPIC_CUSTOM_HEADERS: 'x-one: 1\nx-macro-agent-session-id: w',
  });
});

// What `finish` in services/agent_harness_service/src/teammates.rs answers.
test('the finish answer is the harness route’s shape', () => {
  expect(FinishAnswer.parse(JSON.parse('{"finished":true}'))).toEqual({
    finished: true,
  });
  expect(FinishAnswer.safeParse(JSON.parse('{"ok":true}')).success).toBe(false);
});

test('finishing posts through the relay in a span, and every failure is a value', async () => {
  const ok = relayed(() => Response.json({ finished: true }));
  expect(await finishWake(ok.relay, 'wake-1')).toEqual({
    outcome: 'finished',
  });
  const [request] = ok.sent;
  expect(request?.url).toBe('http://relay/brain/teammate/wakes/wake-1/finish');
  expect(request?.headers.get('authorization')).toBe('Bearer capability');
  expect(ok.spans).toEqual([
    {
      name: 'teammate.wake.finish',
      'agent.wake_id': 'wake-1',
      outcome: 'finished',
    },
  ]);

  expect(
    await finishWake(
      relayed(() => Response.json({ finished: false })).relay,
      'wake-1'
    )
  ).toEqual({ outcome: 'unknown' });
  expect(
    await finishWake(
      relayed(() => new Response(null, { status: 503 })).relay,
      'wake-1'
    )
  ).toEqual({ outcome: 'refused', status: 503 });
  expect(
    await finishWake(relayed(() => Response.json({ what: 1 })).relay, 'w')
  ).toEqual({ outcome: 'malformed' });
  expect(
    await finishWake(
      relayed(() => {
        throw new TypeError('unreachable');
      }).relay,
      'wake-1'
    )
  ).toEqual({ outcome: 'unreachable', error: 'TypeError' });
});

/**
 * `BudgetStatus` as `read_own_budget` in
 * services/agent_harness_service/src/teammates.rs serializes it (camelCase;
 * `state` and `scope` snake_case; `resetsOn` a `NaiveDate`).
 */
const rustStatus = {
  headsUp:
    '{"state":"heads_up","scope":"teammate","spentMinor":40500,"limitMinor":50000,"currency":"USD","resetsOn":"2026-12-01"}',
  openNoLimit:
    '{"state":"open","scope":null,"spentMinor":120,"limitMinor":null,"currency":"USD","resetsOn":"2026-12-01"}',
};

test('the month is read in the harness route’s shape; a limit is always named at 80% or at it', () => {
  expect(MonthlyBudget.parse(JSON.parse(rustStatus.headsUp))).toEqual({
    state: 'heads_up',
    scope: 'teammate',
    spentMinor: 40_500,
    limitMinor: 50_000,
    currency: 'USD',
    resetsOn: '2026-12-01',
  });
  expect(MonthlyBudget.parse(JSON.parse(rustStatus.openNoLimit)).state).toBe(
    'open'
  );
  // At a limit with no limit named, or in another currency: not the route's.
  expect(
    MonthlyBudget.safeParse({
      ...JSON.parse(rustStatus.headsUp),
      scope: null,
      limitMinor: null,
    }).success
  ).toBe(false);
  expect(
    MonthlyBudget.safeParse({
      ...JSON.parse(rustStatus.headsUp),
      currency: 'JPY',
    }).success
  ).toBe(false);
});

test("the month's limits are read through the relay in a span; every failure is a value", async () => {
  const ok = relayed(() => new Response(rustStatus.headsUp));
  const read = await readMonthlyBudget(ok.relay);
  expect(read.outcome === 'answered' && read.value.state).toBe('heads_up');
  const [request] = ok.sent;
  expect(request?.url).toBe('http://relay/brain/teammate/budget');
  expect(request?.method).toBe('POST');
  expect(ok.spans).toEqual([
    {
      name: 'teammate.budget.read',
      outcome: 'answered',
      'budget.state': 'heads_up',
    },
  ]);
  expect(
    await readMonthlyBudget(
      relayed(() => Response.json({ state: 'what' })).relay
    )
  ).toEqual({ outcome: 'malformed' });
  expect(
    await readMonthlyBudget(
      relayed(() => new Response('', { status: 503 })).relay
    )
  ).toEqual({ outcome: 'refused', status: 503 });
});
