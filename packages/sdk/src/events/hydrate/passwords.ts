import { match } from 'ts-pattern';
import { Team } from '../../entities/teams/team';
import type { MacroClient } from '../../utils/client';
import type { MacroEvent } from '../types';

export type PasswordEvent = Extract<
  MacroEvent,
  { event_type: `passwords.${string}` }
>;

/**
 * Attach the team handle to a vault event. Both are private to the agent
 * they name: an access request was resolved, or an item it may use as a
 * credential changed (drop any cached value).
 */
export function hydratePasswordEvent(
  client: MacroClient,
  event: PasswordEvent,
) {
  return match(event)
    .with(
      { event_type: 'passwords.access_request.resolved' },
      ({ metadata }) => ({
        event_type: 'passwords.access_request.resolved' as const,
        metadata,
        team: Team.byId(client, metadata.teamId),
      }),
    )
    .with({ event_type: 'passwords.credential.changed' }, ({ metadata }) => ({
      event_type: 'passwords.credential.changed' as const,
      metadata,
      team: Team.byId(client, metadata.teamId),
    }))
    .exhaustive((unknown) => {
      console.warn('macro sdk: unknown passwords event', unknown);
      return undefined;
    });
}
