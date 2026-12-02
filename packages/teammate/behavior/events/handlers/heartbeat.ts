import type { EventContext } from '@macro-inc/muppet/core/agent';
import { behavior } from '@macro-inc/muppet/core/behavior';
import type { Source } from '@macro-inc/muppet/core/event';
import type { Fired } from '@macro-inc/muppet/utilities/schedules';
import { instant } from '@macro-inc/muppet/utilities/time';
import { z } from 'zod';
import { budgetNotice, budgetRefused } from '../../agent/budget.ts';
import { commit, wakeMessage } from '../../capabilities/heartbeat/commit.ts';
import {
  limits,
  logs,
  type Paths,
} from '../../capabilities/heartbeat/config.ts';
import {
  beatOf,
  type Needs,
  repositoryOf,
} from '../../capabilities/heartbeat/live.ts';
import {
  actionOf,
  tick,
  watched,
} from '../../capabilities/heartbeat/schedules.ts';
import {
  type StuckCheck,
  stuckLimits,
} from '../../capabilities/heartbeat/stuck.ts';
import {
  beat,
  type Checked,
  type Stale,
} from '../../capabilities/heartbeat/tick.ts';
import { ownedByJobs } from '../../capabilities/jobs/names.ts';
import type { TelemetryContext } from '../../capabilities/telemetry/context.ts';
import { withinLimits } from '../../capabilities/telemetry/diagnosis.ts';
import { readJson, writeJson } from '../../context/disk.ts';
import { trackMaintenanceTask } from '../../context/runtime-maintenance.ts';
import { millisecondsSince, recordOutcome } from './outcome.ts';

const schedulesSource = 'schedules';
/** A schedule that wakes the agent. */
const scheduledWakeSpan = 'agent.scheduled_wake';
/** A heartbeat's decision on a check of stale work. */
const stuckCheckSpan = 'agent.heartbeat.stuck_check';
/** The check's own wake. */
const stuckWakeSpan = 'agent.stuck_check';
/** When each check was decided: kept two days, for the hourly and daily limits. */
const Decided = z.array(z.string());
const keptFor = Temporal.Duration.from({ hours: 48 });

type HeartbeatNeeds = Needs &
  Pick<TelemetryContext, 'budgetToday'> & {
    readonly stuckChecks: {
      readonly push: (check: StuckCheck) => Promise<void>;
    };
  };

/**
 * Whether a check on stale work may wake the agent now, within the same
 * limits as a diagnosis; if so it is recorded and handed to its own source,
 * whose wake runs on the check's short profile. Each decision is a span.
 */
export const checkWithin =
  (
    context: Pick<
      HeartbeatNeeds,
      'trace' | 'clock' | 'disk' | 'log' | 'budgetToday' | 'stuckChecks'
    > & {
      readonly heartbeat: { readonly paths: Pick<Paths, 'checks'> };
    }
  ) =>
  (prompt: string, stale: Stale): Promise<Checked> =>
    context.trace(stuckCheckSpan, async (span) => {
      const { clock, disk, heartbeat, log } = context;
      span.set('agent.stuck.kinds', stale.kinds.join(','));
      span.set('agent.stuck.fresh', stale.fresh);
      const now = clock.now();
      const kept = (
        (await readJson(disk, heartbeat.paths.checks, Decided)) ?? []
      ).filter(
        (at) => Temporal.Instant.compare(instant(at), now.subtract(keptFor)) > 0
      );
      const decided = kept.map(instant);
      const budget = await context.budgetToday();
      const decision = withinLimits({
        limits: stuckLimits,
        same: decided,
        all: decided,
        now,
        dayBegan: budget.began,
        spent: budget.spent,
        perDayUsd: budget.perDayUsd,
      });
      span.set('agent.stuck.outcome', decision.kind);
      if (decision.kind === 'skip') {
        span.set('agent.stuck.held', decision.why);
        return { kind: 'held', why: decision.why };
      }
      await writeJson(disk, heartbeat.paths.checks, [...kept, now.toString()]);
      // Not awaited: the check runs as its own wake; the tick goes on.
      void context.stuckChecks
        .push({
          prompt,
          ...stale,
          ...(span.traceparent() === undefined
            ? {}
            : { traceparent: span.traceparent() }),
        })
        .catch((error: unknown) =>
          log.event(logs.heartbeat, {
            failed: 'stuck check',
            error: String(error),
          })
        );
      return { kind: 'started' };
    });
const reason = 'reason';
const Firing = z.object({ name: z.string() });

/**
 * Every change the agent makes to its memory or its code is a commit: after each
 * wake, whatever is in the tree is committed, and pushed if there is a
 * remote. It never throws: a commit that can't happen now is retried by the
 * next one.
 */
const commitAfter = async (
  context: Needs,
  event: EventContext,
  ok: boolean
): Promise<void> => {
  const firing = Firing.safeParse(event.payload);
  const message = wakeMessage({
    source: event.name,
    schedule:
      event.name === schedulesSource && firing.success
        ? firing.data.name
        : undefined,
    tick,
    reason: context.heartbeat.awake.get(reason),
    ok,
  });
  const result = await commit(
    repositoryOf(context),
    message,
    limits.commitLockWait
  ).catch((error: unknown) => `threw: ${String(error)}`);
  if (result !== 'clean' && result !== 'committed' && result !== 'pushed')
    await context.log.event(logs.heartbeat, { commit: message, result });
};

/**
 * What the heartbeat does when a schedule fires, and after every wake. It
 * needs the scheduler's `schedules` source, which the behavior that composes
 * it provides.
 */
export const heartbeatHandlers = (
  clock: {
    readonly sources: { readonly schedules: Source<Fired> };
  },
  checks: {
    readonly sources: { readonly stuckChecks: Source<StuckCheck> };
  }
) =>
  behavior<HeartbeatNeeds>()
    .source({
      schedules: clock.sources.schedules,
      stuckChecks: checks.sources.stuckChecks,
    })
    .on(
      (sources) => sources.schedules,
      async (fired, context) => {
        const { heartbeat, log, schedules, chat, config, disk } = context;
        await log.event(logs.schedules, { name: fired.name, due: fired.due });

        if (fired.name === tick) {
          // One tick at a time: a run can outlast the half hour to the next.
          if (heartbeat.awake.has(reason)) {
            await log.event(logs.heartbeat, { woke: false, held: true });
            return;
          }
          // A tick that can't finish is in the log, and the next one tries
          // again.
          const beaten = await beat(
            beatOf(context, context.wake, checkWithin(context))
          ).catch(async (error: unknown) => {
            await log.event(logs.heartbeat, {
              failed: 'tick',
              error: String(error),
            });
            throw error;
          });
          if (beaten.kind === 'asleep' || beaten.kind === 'checking') return;
          // The tick doesn't wait for the agent: other schedules fire while it works.
          heartbeat.awake.set(reason, beaten.reason);
          void trackMaintenanceTask(() =>
            beaten.finished.finally(() => heartbeat.awake.delete(reason))
          );
          return;
        }

        // The job runner's scan and checks: the later area runs those.
        if (ownedByJobs(fired.name)) return;

        // A schedule that says in its data what it does. A send that fails
        // throws, so a watch stays for its next firing.
        const file = watched(fired);
        const action = actionOf(
          fired,
          file === undefined || (await disk.exists(file))
        );
        if (action.kind === 'none') return;
        // What is scheduled is what the schedules say; what happened is in
        // the log. So a watch that has acted, and a one-shot that has
        // fired, leave: neither will ever fire again.
        const once = (await schedules.list()).some(
          ({ name, schedule }) => name === fired.name && 'at' in schedule
        );
        const finish = async (): Promise<void> => {
          if (action.thenRemove || once) await schedules.remove(fired.name);
        };
        if (action.kind === 'dm') {
          await chat.dm(config.owner, action.text);
          await finish();
          return;
        }
        // A wake's run is one span, in the trace of whatever set it.
        void trackMaintenanceTask(() =>
          context
            .trace(
              scheduledWakeSpan,
              async (span) => {
                const queued = millisecondsSince(
                  fired.due,
                  context.clock.now()
                );
                if (queued !== undefined)
                  span.set('agent.schedule.late_ms', queued);
                const woke = await context.wake(action.text);
                recordOutcome(span, 'agent.schedule', woke);
                return woke;
              },
              action.traceparent
            )
            .then((woke) => (woke.kind === 'done' ? finish() : undefined))
            .catch(() => undefined)
        );
      }
    )
    .on(
      (sources) => sources.stuckChecks,
      async (check, context) => {
        // A check's run: its own event, so its own short profile.
        // In the trace of the tick's decision.
        await context.trace(
          stuckWakeSpan,
          async (span) => {
            span.set('agent.stuck.kinds', check.kinds.join(','));
            const woke = await context.wake(check.prompt);
            recordOutcome(span, 'agent.stuck', woke);
          },
          check.traceparent
        );
      }
    )
    .on(
      (sources) => sources.hooks.postReply,
      ({ wake }, context) => commitAfter(context, wake.event, true)
    )
    .on(
      (sources) => sources.hooks.failed,
      async (failure, context) => {
        // A handler that threw changed nothing a wake would have: only a failed wake is committed.
        if (failure.kind !== 'wake') return;
        // A wake the budget refused never ran: nothing to commit, and the
        // owner is told the first time each day.
        if (budgetRefused(failure.error)) {
          const notice = budgetNotice(failure.error);
          if (notice !== undefined)
            await context.chat.dm(context.config.owner, notice);
          return;
        }
        await commitAfter(context, failure.wake.event, false);
      }
    );
