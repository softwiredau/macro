import { expect, test } from 'bun:test';
import type { HarnessPorts } from '../../context/harness.ts';
import { FinishAnswer, finishWake, wakeHeaders } from '../billing.ts';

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
