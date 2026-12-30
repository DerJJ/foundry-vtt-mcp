// Checks the built server's tool list, without Foundry: every tool loads, takes an object with an
// `action`, does not refuse extra properties, and can describe each of its actions. The list has to
// equal the golden snapshot, so a build that is older than the source fails too.
// Run `npm run build:server` first.
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'packages/mcp-server/dist');
const golden = path.join(root, 'packages/mcp-server/src/__golden__/tools-list.json');

const problems = [];
const check = (ok, message) => {
  if (!ok) problems.push(message);
};

if (!fs.existsSync(path.join(dist, 'registry/create-tool-registry.js'))) {
  console.error('[MCP schema check] No build found. Run "npm run build:server" first.');
  process.exit(1);
}
const load = file => import(pathToFileURL(path.join(dist, file)).href);
const [
  { createToolRegistry },
  { DOMAIN_TOOLS },
  { Logger },
  { getSystemRegistry },
  { FoundryClient },
  { config },
] = await Promise.all([
  load('registry/create-tool-registry.js'),
  load('registry/domain-tools.js'),
  load('logger.js'),
  load('systems/index.js'),
  load('foundry-client.js'),
  load('config.js'),
]);

const logger = new Logger({ level: 'error', enableConsole: false, enableFile: false });
// Never connected: listing and checking schemas must not need Foundry.
const foundryClient = new FoundryClient(config.foundry, logger);
const registry = createToolRegistry({
  foundryClient,
  logger,
  systemRegistry: getSystemRegistry(logger),
  backendComfyUIHandlers: {},
});

const tools = JSON.parse(JSON.stringify(registry.list()));
check(
  tools.length === DOMAIN_TOOLS.length,
  `${tools.length} tools, ${DOMAIN_TOOLS.length} expected`
);
let actions = 0;
for (const { name, description, inputSchema } of tools) {
  check(/^[a-zA-Z0-9_-]{1,64}$/.test(name), `${name}: not a valid MCP tool name`);
  check(description?.length > 0, `${name}: no description`);
  check(inputSchema?.type === 'object', `${name}: the input is not an object`);
  check(inputSchema?.required?.includes('action'), `${name}: action is not required`);
  check(inputSchema?.additionalProperties !== false, `${name}: refuses extra properties`);
  const spec = DOMAIN_TOOLS.find(tool => tool.name === name);
  for (const [action, { systems }] of Object.entries(spec?.actions ?? {})) {
    actions++;
    // Actions for one game system are left out of the general list on purpose.
    if (!systems)
      check(description.includes(`- ${action}(`), `${name}.${action}: not in the description`);
  }
}
const expected = JSON.parse(fs.readFileSync(golden, 'utf8'));
check(
  JSON.stringify(tools) === JSON.stringify(expected),
  'the list differs from the golden snapshot: build again, or refresh it with UPDATE_GOLDEN=1 npm test'
);

for (const problem of problems) console.error(`- ${problem}`);
console.log(
  problems.length
    ? `[MCP schema check] FAIL: ${problems.length} problem(s)`
    : `[MCP schema check] PASS: ${tools.length} tools, ${actions} actions`
);
process.exit(problems.length ? 1 : 0);
