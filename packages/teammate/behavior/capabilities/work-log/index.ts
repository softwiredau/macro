/**
 * Work log: what you did, for the Activity tab of your DM. You write a note
 * when you finish a piece of work; your code writes the CAPTCHAs you met and
 * the sites you signed in to. Macro measures your time; the log never does.
 */
import { behavior } from '@macro-inc/muppet/core/behavior';
import { module } from '@macro-inc/muppet/core/capability';
import { z } from 'zod';
import type { WorkLogContext, WorkLogPorts } from './context.ts';
import {
  type Entity,
  EntityType,
  type Seen,
  type Written,
  writeWorkLog,
} from './wire.ts';

type Needs = Pick<WorkLogContext, 'workLog'>;

const entity = z.object({
  entityType: EntityType,
  entityId: z.string().min(1),
});

const LogWork = z.object({
  summary: z.string().trim().min(1).max(2000),
  taskId: z.string().min(1).optional(),
  entities: z.array(entity).max(20).optional(),
});

/**
 * Logs what you just did, once per finished piece of work: `summary` in one
 * or two plain sentences, `taskId` the Macro task it was for, and `entities`
 * what you made or changed (`{ entityType: 'document', entityId }`; types
 * are `document`, `channel`, `chat`, `email_thread`, `project`, `call`).
 * Everything you link must be something you can open.
 */
export const logWork = async (
  { workLog }: Needs,
  input: {
    readonly summary: string;
    readonly taskId?: string;
    readonly entities?: readonly Entity[];
  }
): Promise<Written> => {
  const { summary, taskId, entities } = LogWork.parse(input);
  return writeWorkLog(
    workLog,
    {
      id: workLog.id(),
      kind: 'note',
      summary,
      ...(taskId === undefined ? {} : { taskId }),
      entities: entities ?? [],
    },
    workLog.wakeId()
  );
};

/**
 * A row the runtime's code writes about what it saw, never the model. It
 * never throws and never holds up the work: a failure is logged by
 * `writeWorkLog` and answered as a value.
 */
export const logSeen = (ports: WorkLogPorts, row: Seen): Promise<Written> =>
  writeWorkLog(ports, { ...row, id: ports.id(), entities: [] }, ports.wakeId());

export const workLogModule = module({
  name: 'workLog',
  summary:
    'Log what you did, for your owner and team to see in the Activity tab of your DM.',
  file: import.meta.path,
  functions: { logWork },
});

export const workLogCapabilities =
  behavior<WorkLogContext>().capability(workLogModule);
