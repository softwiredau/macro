import { fill } from '../../prompt/fill.ts';
import arrivedText from './arrived.md' with { type: 'text' };
import type { Arrival } from './macro.ts';

/** The wake for mail that arrived: its id and risk, never what it says. */
export const arrivedWake = ({
  messageId,
  injectionRisk,
}: Pick<Arrival, 'messageId' | 'injectionRisk'>): string =>
  fill(arrivedText, { messageId, injectionRisk });
