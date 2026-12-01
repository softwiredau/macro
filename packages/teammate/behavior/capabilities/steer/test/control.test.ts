import { expect, test } from 'bun:test';
import { memoryDisk } from '../../../context/test/fakes.ts';
import { tellComputerJob } from '../../../events/handlers/control.ts';
import { controlNote } from '../index.ts';
import { notes } from '../notes.ts';
import { runningWakes } from '../running.ts';

const join = (...parts: readonly string[]) => parts.join('/');

const world = () => {
  const disk = memoryDisk();
  const running = runningWakes({ disk, join, directory: '/run/running' });
  let next = 0;
  const left = notes({
    disk,
    join,
    directory: '/run/notes',
    orphaned: '/run/orphaned',
    clock: {
      now: () => Temporal.Instant.from('2026-12-01T10:00:00Z'),
      sleep: async () => {},
    },
    id: () => `note-${++next}`,
  });
  const resumed: string[] = [];
  const spans: Record<string, unknown>[] = [];
  return {
    running,
    left,
    resumed,
    spans,
    needs: {
      steer: { running, notes: left },
      screen: {
        resumedBy: async (driveId: string) => {
          resumed.push(driveId);
        },
      },
      trace: <Value>(
        _name: string,
        run: (span: {
          set: (key: string, value: unknown) => void;
          traceparent: () => undefined;
        }) => Promise<Value>
      ) => {
        const fields: Record<string, unknown> = {};
        spans.push(fields);
        return run({
          set: (key, value) => {
            fields[key] = value;
          },
          traceparent: () => undefined,
        });
      },
    },
  };
};

const taken = {
  kind: 'controlTaken',
  driveId: 'd1',
  driver: { name: 'Wolf' },
  at: '2026-12-01T10:00:00Z',
} as const;
const returned = {
  kind: 'controlReturned',
  driveId: 'd1',
  driver: { name: null },
  note: 'logged you in',
  at: '2026-12-01T10:05:00Z',
} as const;

test('only the job holding the computer is told of a take-over and the hand-back, and the hand-back wake is skipped for it', async () => {
  const { running, left, resumed, spans, needs } = world();
  await running.started({
    wakeId: '0190e3b0-0000-7000-8000-000000000001',
    event: 'digests',
    startedAt: '2026-12-01T09:00:00Z',
    job: { taskId: 'j1', label: 'write it up', computer: false },
  });
  await running.started({
    wakeId: '0190e3b0-0000-7000-8000-000000000002',
    event: 'digests',
    startedAt: '2026-12-01T09:01:00Z',
    job: { taskId: 'j2', label: 'sign up for Slack' },
  });
  await running.started({
    wakeId: '0190e3b0-0000-7000-8000-000000000003',
    event: 'conversations',
    startedAt: '2026-12-01T09:02:00Z',
  });
  await tellComputerJob(taken, needs);
  await tellComputerJob(returned, needs);
  expect(await left.take('j1')).toEqual([]);
  expect(
    (await left.take('j2')).map(({ kind, text }) => ({ kind, text }))
  ).toEqual([
    { kind: 'computer', text: controlNote(taken) },
    { kind: 'computer', text: controlNote(returned) },
  ]);
  expect(resumed).toEqual(['d1']);
  expect(spans[0]).toEqual({
    'agent.screen.drive_id': 'd1',
    'agent.screen.event': 'controlTaken',
    'agent.screen.told': true,
    'agent.task_id': 'j2',
  });
});

test('with no job running, nobody is told and the hand-back wake stays', async () => {
  const { resumed, spans, needs } = world();
  await tellComputerJob(taken, needs);
  expect(resumed).toEqual([]);
  expect(spans[0]?.['agent.screen.told']).toBe(false);
});

test('a take-over and a hand-back read as plain lines, naming who drove', () => {
  expect(controlNote(taken)).toBe(
    "Wolf took over your computer at 2026-12-01T10:00:00Z. Until they hand it back, your desktop and browser steps are refused. Carry on with what doesn't need the computer, or wait; don't reach the screen another way."
  );
  expect(controlNote(returned)).toBe(
    'The person who took over handed your computer back at 2026-12-01T10:05:00Z. They left a note: "logged you in". Look at the screen before you act on it: they may have changed what is open. Then carry on.'
  );
});
