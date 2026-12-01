import { behavior } from '@macro-inc/muppet/core/behavior';
import type { Source } from '@macro-inc/muppet/core/event';
import type { Fired } from '@macro-inc/muppet/utilities/schedules';
import { budgetNotice, budgetRefused } from '../../agent/budget.ts';
import { logs } from '../../capabilities/heartbeat/config.ts';
import { beatOf, type Needs } from '../../capabilities/heartbeat/live.ts';
import {
  actionOf,
  tick,
  watched,
} from '../../capabilities/heartbeat/schedules.ts';
import { beat } from '../../capabilities/heartbeat/tick.ts';
import { ownedByJobs } from '../../capabilities/jobs/names.ts';
import { trackMaintenanceTask } from '../../context/runtime-maintenance.ts';
import { millisecondsSince, recordOutcome } from './outcome.ts';

/** A schedule that wakes the agent. */
const scheduledWakeSpan = 'agent.scheduled_wake';
const reason = 'reason';

/**
 * What the heartbeat does when a schedule fires, and when a wake was refused
 * for the budget. It
 * needs the scheduler's `schedules` source, which the behavior that composes
 * it provides.
 */
export const heartbeatHandlers = (clock: {
  readonly sources: { readonly schedules: Source<Fired> };
}) =>
  behavior<Needs>()
    .source({ schedules: clock.sources.schedules })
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
          const beaten = await beat(beatOf(context, context.wake)).catch(
            async (error: unknown) => {
              await log.event(logs.heartbeat, {
                failed: 'tick',
                error: String(error),
              });
              throw error;
            }
          );
          if (beaten.kind === 'asleep') return;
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
      (sources) => sources.hooks.failed,
      async (failure, context) => {
        if (failure.kind !== 'wake') return;
        // A wake the budget refused never ran: the owner is told the first
        // time each day.
        if (!budgetRefused(failure.error)) return;
        const notice = budgetNotice(failure.error);
        if (notice !== undefined)
          await context.chat.dm(context.config.owner, notice);
      }
    );
