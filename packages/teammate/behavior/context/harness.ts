/**
 * The harness's teammate routes (`/brain/teammate/*`, in
 * `services/agent_harness_service/src/teammates.rs`), reached through the
 * agent's relay, which swaps the relay's capability for the agent's key.
 * Every call answers with a value, never a throw.
 */
import type { z } from 'zod';
import type { Trace } from '../agent/claude.ts';

/** The header the harness reads a wake off: on each model call, and on a work-log row. */
export const wakeHeader = 'x-macro-agent-session-id';

/** The agent's relay to Macro, how to send through it, and its spans. */
export type HarnessPorts = {
  readonly relay: () => Promise<{
    readonly url: string;
    readonly token: string;
  }>;
  readonly fetch: (request: Request) => Promise<Response>;
  readonly trace: Trace;
};

/** What a route answered, read against its Rust response type. */
export type Answer<Value> =
  | { readonly outcome: 'answered'; readonly value: Value }
  /** The harness refused it: its status. */
  | { readonly outcome: 'refused'; readonly status: number }
  /** No answer: the relay or the harness unreachable, or out of time. */
  | { readonly outcome: 'unreachable'; readonly error: string }
  /** An answer that isn't the route's type: the two sides disagree. */
  | { readonly outcome: 'malformed' };

/** What a failed answer was, for a log line. */
export const failure = (
  answer: Exclude<Answer<unknown>, { readonly outcome: 'answered' }>
): Record<string, string | number> =>
  answer.outcome === 'refused'
    ? { outcome: 'refused', status: answer.status }
    : answer.outcome === 'unreachable'
      ? { outcome: 'unreachable', error: answer.error }
      : { outcome: 'malformed' };

/** POST `body` to `route` (under `brain/`), in the wake `wakeId` names when given. */
export const askHarness = async <Value>(
  { relay, fetch }: Pick<HarnessPorts, 'relay' | 'fetch'>,
  route: string,
  answer: z.ZodType<Value>,
  {
    body,
    wakeId,
    timeoutMs,
  }: {
    readonly body: unknown;
    readonly wakeId?: string | undefined;
    readonly timeoutMs?: number;
  }
): Promise<Answer<Value>> => {
  let response: Response;
  try {
    const { url, token } = await relay();
    response = await fetch(
      new Request(`${url.replace(/\/+$/, '')}/${route}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(wakeId === undefined ? {} : { [wakeHeader]: wakeId }),
        },
        body: JSON.stringify(body),
        ...(timeoutMs === undefined
          ? {}
          : { signal: AbortSignal.timeout(timeoutMs) }),
      })
    );
  } catch (error) {
    return {
      outcome: 'unreachable',
      error: error instanceof Error ? error.name : 'unknown',
    };
  }
  if (!response.ok) return { outcome: 'refused', status: response.status };
  // A body that isn't JSON is no answer of the route's type either: malformed.
  const parsed = answer.safeParse(await response.json().catch(() => undefined));
  return parsed.success
    ? { outcome: 'answered', value: parsed.data }
    : { outcome: 'malformed' };
};
