/**
 * The solver's context: its settings, the agent's current tab, the
 * browser's driver lease, and the page-submit watch's process, built once.
 * With that process (`submit-process.ts`), the only file of the area that
 * touches the world.
 */

import { join } from 'node:path';
import { behavior, type ContextOf } from '@macro-inc/muppet/core/behavior';
import type { Base } from '../../context/index.ts';
import {
  agentTelemetryId,
  telemetryEnvironment,
} from '../../context/telemetry.ts';
import type { BrowserPorts } from '../browser/context.ts';
import { captchaConfig } from './config.ts';
import { type Page, withCurrentPage } from './page.ts';
import type { SubmitWatch } from './submit.ts';
import type { SubmitProcessInput } from './submit-process.ts';

/** The watch's own process (`submit-process.ts`). */
const submitProcess = join(import.meta.dir, 'submit-process.ts');

export type CaptchaPorts = {
  readonly config: ReturnType<typeof captchaConfig>;
  /** The browser's DevTools, where the solver finds the challenge's tab again. */
  readonly browserEndpoint: string;
  readonly withPage: <Value>(
    use: (page: Page) => Promise<Value>
  ) => Promise<Value>;
  readonly driving: BrowserPorts['driving'];
  readonly fetch: (request: Request) => Promise<Response>;
  /**
   * Starts watching a solved tab for the page's own submit, in the
   * background (`submit.ts`), under the span `parent`. Returns at once.
   */
  readonly watchSubmit: (watch: SubmitWatch, parent?: string) => void;
};

const captchaPorts = (base: Base, browser: BrowserPorts): CaptchaPorts => {
  const config = captchaConfig(base);
  return {
    config,
    browserEndpoint: browser.config.endpoint,
    withPage: (use) => withCurrentPage(browser.config.endpoint, use),
    driving: browser.driving,
    fetch: (request) => fetch(request),
    // Its own detached process: a script's process exits once it returns.
    watchSubmit: (watch, parent) => {
      const input: SubmitProcessInput = {
        endpoint: browser.config.endpoint,
        watchMs: config.submitWatchMs,
        agentId: agentTelemetryId(base.config.me),
        ...(parent === undefined ? {} : { traceparent: parent }),
        watch,
      };
      base.shell.start(
        [process.execPath, submitProcess, JSON.stringify(input)],
        {
          cwd: base.config.root,
          env: telemetryEnvironment(process.env),
          detached: true,
        }
      );
    },
  };
};

export const captchaContext = (base: Base, browser: BrowserPorts) =>
  behavior<Base>().decorate({ captcha: captchaPorts(base, browser) });

export type CaptchaContext = ContextOf<ReturnType<typeof captchaContext>>;
