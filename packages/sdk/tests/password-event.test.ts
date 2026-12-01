import { describe, expect, spyOn, test } from 'bun:test';
import {
  hydratePasswordEvent,
  type PasswordEvent,
} from '../src/events/hydrate/passwords';
import type { MacroClient } from '../src/utils/client';

const client = {} as unknown as MacroClient;

describe('hydratePasswordEvent', () => {
  test('credential.changed carries the item id and the team', () => {
    const event: PasswordEvent = {
      event_type: 'passwords.credential.changed',
      metadata: {
        teamId: '0198a4cc-e138-7670-a308-a6b766602701',
        itemId: '0198a4cc-e138-7670-a308-a6b766602702',
      },
    };

    const hydrated = hydratePasswordEvent(client, event);

    expect(hydrated?.event_type).toBe('passwords.credential.changed');
    expect(hydrated?.metadata.itemId).toBe(
      '0198a4cc-e138-7670-a308-a6b766602702',
    );
    expect(hydrated?.team.id).toBe('0198a4cc-e138-7670-a308-a6b766602701');
  });

  test('an event type from a newer server is skipped instead of throwing', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const fromNewerServer = JSON.parse(
      '{"event_type":"passwords.item.archived","metadata":{}}',
    );

    expect(hydratePasswordEvent(client, fromNewerServer)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
