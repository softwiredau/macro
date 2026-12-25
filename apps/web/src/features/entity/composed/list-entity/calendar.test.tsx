import { render, screen } from '@solidjs/testing-library';
import { describe, expect, it, vi } from 'vitest';
import type { CalendarEventEntity } from '../../types/entity';
import { CalendarEventWhen, CalendarWideContent } from './calendar';

vi.mock('@core/user', () => ({
  emailToMacroId: (email: string) =>
    email.includes('@') ? `macro|${email}` : undefined,
  getDisplayName: (id: string) =>
    id === 'macro|jacob@macro.com'
      ? 'Jacob Beckerman'
      : id.replace(/^macro\|/, ''),
}));
vi.mock('@core/component/UserIcon', () => ({ UserIcon: () => null }));
vi.mock('../../entity', () => ({
  Entity: {
    Title: (props: { entity: { name: string } }) => props.entity.name,
  },
}));

function event(
  organizer: CalendarEventEntity['organizer']
): CalendarEventEntity {
  return {
    id: 'event',
    name: 'Out of office',
    ownerId: 'macro|gab@macro.com',
    type: 'calendar_event',
    status: 'confirmed',
    isReadOnly: false,
    organizer,
    time: {
      kind: 'timed',
      startsAt: '2026-08-14T04:00:00Z',
      endsAt: '2026-08-15T04:00:00Z',
    },
  };
}

describe('CalendarEventWhen organizer', () => {
  it('names a shared calendar by the name the source supplied, not its address', () => {
    render(() => (
      <CalendarEventWhen
        entity={event({
          name: 'Macro Vacation',
          email: 'c_03728f99@group.calendar.google.com',
        })}
      />
    ));

    expect(screen.getByText('Macro Vacation')).toBeTruthy();
    expect(screen.queryByText(/group\.calendar\.google\.com/)).toBeNull();
  });

  it('prefers the Macro profile name when the organizer has one', () => {
    render(() => (
      <CalendarEventWhen
        entity={event({ name: 'jacob', email: 'jacob@macro.com' })}
      />
    ));

    expect(screen.getByText('Jacob Beckerman')).toBeTruthy();
  });

  it('falls back to the email when the organizer has neither a profile nor a name', () => {
    render(() => (
      <CalendarEventWhen entity={event({ email: 'someone@example.com' })} />
    ));

    expect(screen.getByText('someone@example.com')).toBeTruthy();
  });
});

describe('CalendarWideContent description preview', () => {
  it('shows HTML descriptions as plain text and does not double-unescape entities', () => {
    render(() => (
      <CalendarWideContent
        entity={{
          ...event({ name: 'Jacob Beckerman' }),
          description:
            '<p>Bring <b>notes</b> about &amp;lt;script&amp;gt; and Tom &amp; Jerry</p>',
        }}
      />
    ));

    expect(
      screen.getByText('Bring notes about &lt;script&gt; and Tom & Jerry')
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('Bring notes about <');
  });
});
