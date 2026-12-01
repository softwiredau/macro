/**
 * How the eval reaches its models: the way a teammate does, through its own
 * relay to Macro's gateways on an agent's Macro key. The agent is named by
 * its enrollment file, `MUPPET_CREDENTIALS_FILE` (the `KEY=value` file a
 * teammate starts with: `MACRO_GATEWAY`, `MACRO_API_KEY`, overrides), read
 * with the teammate's own parsers. No provider key is ever used.
 */
import { readFile } from 'node:fs/promises';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { parseEnvFile } from '@macro-inc/muppet/utilities/credentials';
import { addresses } from '../behavior/context/addresses.ts';
import { macroKey } from '../behavior/context/index.ts';
import { relayedRuntime } from '../behavior/context/pi.ts';
import { startRelay } from '../behavior/context/relay.ts';
import { variables } from '../behavior/context/startup.ts';

export type Models = {
  /** Pi's model runtime, made on first use. */
  readonly runtime: () => Promise<ModelRuntime>;
  readonly stop: () => void;
};

/** The relay and runtime for an enrollment file's agent. Throws, naming the key, if the file lacks one. */
const relayed = async (file: string) => {
  const parsed = parseEnvFile(await readFile(file, 'utf8'));
  if (parsed.kind === 'malformed')
    throw new Error(`${file} line ${parsed.line}: ${parsed.reason}`);
  const found = addresses(parsed.values);
  if (found.kind === 'invalid') throw new Error(`${file}: ${found.message}`);
  const apiKey = parsed.values[macroKey];
  if (apiKey === undefined || apiKey === '')
    throw new Error(`${file}: ${macroKey} is not in it`);
  const relay = startRelay({
    targets: found.value.hosts,
    speech: found.value.speech,
    brain: found.value.brain,
    apiKey,
  });
  return { relay, runtime: relayedRuntime(relay) };
};

/** Models through the agent the environment's enrollment file names; nothing starts until a model is asked for. */
export const enrolledModels = (
  environment: Readonly<Record<string, string | undefined>>
): Models => {
  let made: ReturnType<typeof relayed> | undefined;
  return {
    runtime: async () => {
      const file = environment[variables.credentialsFile];
      if (file === undefined || file === '')
        throw new Error(
          `${variables.credentialsFile} is not set: the eval reaches its models as an enrolled teammate does, through its agent.env`
        );
      made ??= relayed(file);
      return (await made).runtime;
    },
    stop: () => {
      made?.then(({ relay }) => relay.stop()).catch(() => undefined);
    },
  };
};
