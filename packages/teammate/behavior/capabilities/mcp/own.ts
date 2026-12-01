/**
 * The agent's own MCP servers: remote ones (HTTP or SSE) it added itself,
 * listed in its repository's `config/mcp.json`. The file names each
 * server's address and, when it needs one, the vault item whose field goes
 * in an auth header: never a value. The agent's process reads the file on
 * every request, so a server added in a wake can be used in that wake.
 * Local stdio servers stay the image's allowlist (`stdio.ts`) for now.
 */
import { z } from 'zod';

/** A server's name: what `own` calls it by, and what the guards see. */
export const ownName = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Names the agent can't take: its own capability server and the computer's desktop server. */
export const reservedNames: readonly string[] = ['capabilities', 'desktop'];

export const OwnAuth = z.strictObject({
  /** The header the value goes in. */
  header: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
  /** Put before the value with a space: `Bearer`. */
  scheme: z
    .string()
    .regex(/^[A-Za-z]{1,32}$/)
    .optional(),
  /** The vault item's name: one usable to the agent. */
  item: z.string().min(1),
  /** Its field: a login's `password`, or an API credential's `secret` or `key`. */
  field: z.enum(['password', 'secret', 'key']),
});
export type OwnAuth = z.infer<typeof OwnAuth>;

export const OwnServer = z.strictObject({
  url: z.url({ protocol: /^https$/ }),
  transport: z.enum(['http', 'sse']),
  /** What it is for, in a few words: what `servers` shows. */
  description: z.string().min(1).max(200),
  auth: OwnAuth.optional(),
});
export type OwnServer = z.infer<typeof OwnServer>;

export const OwnServers = z.strictObject({
  servers: z.record(z.string().regex(ownName), OwnServer),
});
export type OwnServers = z.infer<typeof OwnServers>;

/** The file's servers; no file means none. A file that isn't one throws, naming it. */
export const parseOwnServers = (
  text: string | undefined,
  path: string
): OwnServers => {
  if (text === undefined || text.trim() === '') return { servers: {} };
  const wrong = (why: string) =>
    new Error(`${path} isn't a list of your MCP servers: ${why}`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw wrong('not JSON');
  }
  const parsed = OwnServers.safeParse(json);
  if (!parsed.success)
    throw wrong(
      parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')
    );
  return parsed.data;
};

/** The file's text with the server added (or replaced). */
export const withServer = (
  current: OwnServers,
  name: string,
  server: OwnServer
): string =>
  `${JSON.stringify({ servers: { ...current.servers, [name]: server } }, null, 2)}\n`;

/** The file's text without the server. */
export const withoutServer = (current: OwnServers, name: string): string =>
  `${JSON.stringify(
    {
      servers: Object.fromEntries(
        Object.entries(current.servers).filter(([each]) => each !== name)
      ),
    },
    null,
    2
  )}\n`;

/** Why a name can't be the agent's own server's: badly formed, reserved, or one the owner's connections already use. */
export const nameProblem = (
  name: string,
  taken: readonly string[]
): string | undefined => {
  if (!ownName.test(name))
    return `name: "${name}" is lowercase letters, digits and dashes, at most 40`;
  if (reservedNames.includes(name)) return `name: "${name}" is reserved`;
  if (taken.includes(name))
    return `name: "${name}" is already one of your owner's connections or your computer's servers: use that one`;
  return undefined;
};

/** The header a server's auth makes from the vault's value. */
export const authHeader = (
  auth: OwnAuth,
  value: string
): Readonly<Record<string, string>> => ({
  [auth.header]: auth.scheme === undefined ? value : `${auth.scheme} ${value}`,
});

/** The vault, as far as reading an own server's auth value needs it. */
export type HeaderVault = {
  readonly team: () => Promise<string>;
  /** Items by name: id, name, kind and whether the agent may use it. */
  readonly find: (
    teamId: string,
    name: string
  ) => Promise<
    readonly {
      readonly id: string;
      readonly name: string;
      readonly kind: string;
      readonly usable: boolean;
    }[]
  >;
  /** One field's value, disclosed for a request header; throws when refused. */
  readonly disclose: (
    teamId: string,
    itemId: string,
    kind: string,
    field: OwnAuth['field']
  ) => Promise<string>;
};

/** The value an own server's auth header carries, read from the vault item it names (exactly that name, usable). */
export const authValue = async (
  vault: HeaderVault,
  auth: OwnAuth
): Promise<string> => {
  const teamId = await vault.team();
  const item = (await vault.find(teamId, auth.item)).find(
    (hit) => hit.name === auth.item
  );
  if (item === undefined) throw new Error(`no vault item "${auth.item}"`);
  if (!item.usable)
    throw new Error(
      `the vault item "${auth.item}" isn't usable yet: ask your owner with requestSecretAccess`
    );
  return vault.disclose(teamId, item.id, item.kind, auth.field);
};
