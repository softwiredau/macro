import { behavior } from '@macro-inc/muppet/core/behavior';
import type { ScreenPorts } from '../../capabilities/screen/context.ts';
import type { ControlEvent } from '../../capabilities/screen/control.ts';
import type { SteerPorts } from '../../capabilities/steer/context.ts';
import { controlNote } from '../../capabilities/steer/index.ts';
import type { Base } from '../../context/index.ts';
import type { screenSources } from '../sources/screen.ts';

/** The span a take-over or hand-back note is left under. */
export const controlSpan = 'agent.screen.note';

export type ControlNeeds = Pick<Base, 'trace'> & {
  readonly steer: {
    readonly running: Pick<SteerPorts['running'], 'all'>;
    readonly notes: Pick<SteerPorts['notes'], 'add'>;
  };
  readonly screen: Pick<ScreenPorts, 'resumedBy'>;
};

/**
 * Tells the job holding the computer that a person took it, or handed it
 * back, as a note its run is shown after its next tool call. Only that job:
 * no other job may use the computer, so the rest aren't distracted. A job
 * told of a take-over carries on by itself after the hand-back, so the
 * screen area's own hand-back wake skips that drive (`resumedBy`).
 */
export const tellComputerJob = (
  event: ControlEvent,
  { steer, screen, trace }: ControlNeeds
): Promise<void> =>
  trace(controlSpan, async (span) => {
    span.set('agent.screen.drive_id', event.driveId);
    span.set('agent.screen.event', event.kind);
    // The oldest running job not kept off the computer holds it.
    const holder = (await steer.running.all()).find(
      ({ job }) => job !== undefined && job.computer !== false
    )?.job;
    span.set('agent.screen.told', holder !== undefined);
    if (holder === undefined) return;
    span.set('agent.task_id', holder.taskId);
    const traceparent = span.traceparent();
    await steer.notes.add(holder.taskId, {
      kind: 'computer',
      text: controlNote(event),
      ...(traceparent === undefined ? {} : { traceparent }),
    });
    if (event.kind === 'controlTaken') await screen.resumedBy(event.driveId);
  });

export const controlHandlers = (sources: ReturnType<typeof screenSources>) =>
  behavior<ControlNeeds>()
    .use(sources)
    .on((sources) => sources.computer, tellComputerJob);
