// Writes the licence texts of every package that ends up in the bundled server, next to the bundles.
// Most of these licences ask for their notice to travel with copies, and a bundle drops them.
// Usage: node scripts/collect-licenses.mjs  (part of the server's `build:bundle`)
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'packages', 'mcp-server', 'dist', 'THIRD_PARTY_LICENSES.txt');

const listed = execSync('npm ls --omit=dev --all --parseable --workspace=packages/mcp-server', {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'ignore'],
});

const packages = new Map();
for (const line of listed.split(/\r?\n/)) {
  const dir = line.trim();
  if (!/[\\/]node_modules[\\/]/.test(dir) || !existsSync(join(dir, 'package.json'))) continue;
  const info = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  if (info.name.startsWith('@foundry-mcp/')) continue;
  const texts = readdirSync(dir)
    .filter(name => /^(licen[cs]e|copying|notice)/i.test(name) && !/\.(js|ts|json)$/i.test(name))
    .map(name => readFileSync(join(dir, name), 'utf8').trim());
  const author = typeof info.author === 'string' ? info.author : info.author?.name;
  packages.set(`${info.name}@${info.version}`, {
    license: info.license ?? 'see below',
    author,
    texts,
  });
}
if (packages.size === 0) throw new Error('No dependencies found; run npm install first');

const sections = [...packages]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([id, entry]) => {
    const fallback = `No licence file in the package.${entry.author ? ` Author: ${entry.author}.` : ''}`;
    const text = entry.texts.length > 0 ? entry.texts.join('\n\n') : fallback;
    return `${'='.repeat(78)}\n${id} (${entry.license})\n${'='.repeat(78)}\n\n${text}\n`;
  });
writeFileSync(
  target,
  `Third-party software contained in the bundled Foundry MCP server\n\n${sections.join('\n')}`
);
const without = [...packages].filter(([, entry]) => entry.texts.length === 0).map(([id]) => id);
console.log(`${packages.size} licences written to ${target}`);
if (without.length > 0) console.log(`Without a licence file: ${without.join(', ')}`);
