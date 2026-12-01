import { expect, test } from 'bun:test';
import { passthrough } from '../../../agent/claude.ts';
import {
  authHeader,
  authValue,
  type HeaderVault,
  nameProblem,
  type OwnServer,
  parseOwnServers,
  withoutServer,
  withServer,
} from '../own.ts';
import { type StdioSession, serverHost } from '../stdio.ts';

const docs: OwnServer = {
  url: 'https://mcp.docs.test/mcp',
  transport: 'http',
  description: 'Search the docs',
  auth: {
    header: 'Authorization',
    scheme: 'Bearer',
    item: 'Docs API',
    field: 'secret',
  },
};

test('the file lists servers by name, no file is none, and a bad one says what is wrong', () => {
  expect(parseOwnServers(undefined, 'config/mcp.json')).toEqual({
    servers: {},
  });
  const text = withServer({ servers: {} }, 'docs', docs);
  expect(parseOwnServers(text, 'config/mcp.json')).toEqual({
    servers: { docs },
  });
  expect(
    parseOwnServers(withoutServer({ servers: { docs } }, 'docs'), 'p')
  ).toEqual({ servers: {} });
  expect(() => parseOwnServers('{', 'config/mcp.json')).toThrow(
    "config/mcp.json isn't a list of your MCP servers: not JSON"
  );
  // Never a value in the file, and only https.
  expect(() =>
    parseOwnServers(
      JSON.stringify({
        servers: { docs: { ...docs, auth: { ...docs.auth, value: 'sk-123' } } },
      }),
      'config/mcp.json'
    )
  ).toThrow('auth');
  expect(() =>
    parseOwnServers(
      JSON.stringify({
        servers: { docs: { ...docs, url: 'http://mcp.docs.test' } },
      }),
      'p'
    )
  ).toThrow('url');
});

test("a name can't be reserved or one the owner's connections use", () => {
  expect(nameProblem('docs', ['linear', 'Linear'])).toBeUndefined();
  expect(nameProblem('Docs', [])).toContain('lowercase');
  expect(nameProblem('desktop', [])).toContain('reserved');
  expect(nameProblem('capabilities', [])).toContain('reserved');
  expect(nameProblem('linear', ['linear'])).toContain('use that one');
});

test('the auth value comes from the exact vault item, usable, for a header', async () => {
  const disclosed: string[] = [];
  const vault = (usable: boolean): HeaderVault => ({
    team: async () => 'team-1',
    find: async () => [
      { id: 'i-2', name: 'Docs API (old)', kind: 'api', usable: true },
      { id: 'i-1', name: 'Docs API', kind: 'api', usable },
    ],
    disclose: async (teamId, itemId, kind, field) => {
      disclosed.push(`${teamId}/${itemId}/${kind}/${field}`);
      return 'sk-123';
    },
  });
  const auth = docs.auth;
  if (auth === undefined) throw new Error('no auth');
  expect(await authValue(vault(true), auth)).toBe('sk-123');
  expect(disclosed).toEqual(['team-1/i-1/api/secret']);
  await expect(authValue(vault(false), auth)).rejects.toThrow(
    'requestSecretAccess'
  );
  expect(authHeader(auth, 'sk-123')).toEqual({
    Authorization: 'Bearer sk-123',
  });
  expect(authHeader({ ...auth, scheme: undefined }, 'k')).toEqual({
    Authorization: 'k',
  });
});

test('a server added while the agent runs is served at once', async () => {
  let entries: Record<string, OwnServer> = {};
  const started: string[] = [];
  const session: StdioSession = {
    listTools: async () => [
      { name: 'search', inputSchema: { type: 'object' } },
    ],
    callTool: async () => ({ content: [] }),
    close: async () => undefined,
    alive: () => true,
  };
  const host = serverHost<OwnServer>({
    kind: 'own',
    catalog: async () => entries,
    enabled: async () => ({ kind: 'ok', names: new Set(Object.keys(entries)) }),
    start: async (name) => {
      started.push(name);
      return session;
    },
    trace: passthrough,
  });
  const tools = () =>
    host.handle(
      new Request('http://relay/local/mcp-own/docs/tools'),
      'docs',
      'tools'
    );
  expect((await tools()).status).toBe(404);
  entries = { docs };
  const listed = await tools();
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual([
    { name: 'search', inputSchema: { type: 'object' } },
  ]);
  expect(started).toEqual(['docs']);
  const list = await host.handle(
    new Request('http://relay/local/mcp-own'),
    '',
    ''
  );
  expect(await list.json()).toEqual([
    { name: 'docs', description: 'Search the docs' },
  ]);
});
