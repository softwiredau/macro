/**
 * The solver's settings: where the harness says which computer this is (for
 * the owner's screen link), how long a solve may take, and how long the
 * page's own submit is watched for after it. Nothing else in
 * the area names a path.
 */
import type { Config } from '../../context/config.ts';

/** The harness's file naming this computer's harness, under the agent's home (agent-screen core). */
const harnessIdPath = ['state', 'harness-id'] as const;

export type CaptchaConfig = {
  readonly harnessIdFile: string;
  /**
   * Most time one solve gets, both attempts included, before it answers
   * `timeout`: under the driver lease's staleness (`browser/driver.ts`).
   */
  readonly deadlineMs: number;
  /**
   * How long the solved tab is watched, after a solve that didn't navigate,
   * for the page's own submit (`submit.ts`).
   */
  readonly submitWatchMs: number;
};

export const captchaConfig = ({
  config,
  join,
}: {
  readonly config: Pick<Config, 'home'>;
  readonly join: (...parts: readonly string[]) => string;
}): CaptchaConfig => ({
  harnessIdFile: join(config.home, ...harnessIdPath),
  deadlineMs: 300_000,
  submitWatchMs: 120_000,
});
