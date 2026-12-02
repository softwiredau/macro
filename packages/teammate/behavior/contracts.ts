/**
 * What areas provide to each other through the context. An area that needs
 * one of these names it in its `behavior<Needs>()`; the area that owns it
 * decorates the context with it. Nothing else crosses between areas except
 * events, hooks, and capabilities called by name.
 */
import type { Entry } from './capabilities/chat/entry.ts';
import type { Priority, Role } from './capabilities/jobs/digest.ts';

/** Work handed to a later run of its own, which reports back where it was asked. */
export type WorkRequest = {
  /** The task, standing alone: what was asked, by whom, the facts, what done looks like. */
  readonly task: string;
  /** A few words naming the task. */
  readonly label: string;
  /** The conversation the run reports back in. */
  readonly channelId?: string;
  /** The thread in that conversation. Never in a DM. */
  readonly root?: string;
  /** A line saying the agent is on it, posted in that conversation only once the task is saved. */
  readonly ack?: string;
  /** How soon it should run: urgent, high, normal (the default) or low. */
  readonly priority?: Priority;
  /** Whether it needs the computer (the browser, a CAPTCHA, the desktop). One such task runs at a time. */
  readonly computer?: boolean;
  /** The model role to run it on: brain (the default), quick, vision or deep. Never a model's name. */
  readonly role?: Role;
};

/** Whether the acknowledgement reached the conversation. */
export type Acknowledged = 'posted' | 'failed' | 'none';

/** Provided by the later area as `work`. */
export type Work = {
  /** Saves the task, then posts its acknowledgement. Throws, posting nothing, if it can't be saved. */
  readonly start: (
    request: WorkRequest
  ) => Promise<{ readonly id: string; readonly ack: Acknowledged }>;
  /** The tasks waiting, running or just finished, with their latest update, as text for a prompt. "None." if there is none. */
  readonly inFlight: () => Promise<string>;
};

/** Provided by the people area as `people`. */
export type People = {
  /** What the agent knows of these people (by Macro id), as text for a prompt. Empty if there is nothing. Never throws. */
  readonly cards: (
    ids: readonly string[],
    purpose: 'reply' | 'call',
    options?: {
      /** The conversation is the agent and that one person, alone (a DM, a 1:1 call). Only then is what they said in private shown. */
      readonly alone?: boolean;
    }
  ) => Promise<string>;
  /** Records what an exchange showed about the people in it. Returns at once; the work happens later. Never throws. */
  readonly appraise: (exchange: {
    readonly channelId: string;
    readonly messages: readonly Entry[];
  }) => void;
};
