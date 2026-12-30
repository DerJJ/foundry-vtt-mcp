// Live check: walks the domain tools through a real MCP connection against the Foundry world
// that is connected right now, creates test objects, deletes them again, and prints a result per
// action. Needs the built server (`npm run build:server`) and the bridge connected in a GM
// browser. Everything it creates is named with PREFIX; whatever it cannot delete is listed.
//
//   node scripts/live-check.mjs            read, create, change and delete test objects
//   node scripts/live-check.mjs --reload   also reloads the GM browser at the end
//   node scripts/live-check.mjs --upload   also uploads an image (the file stays on the server)
//   node scripts/live-check.mjs --world=<id>   stops before the first change in any other world
//
// The fight runs in a scene of its own, and only while no fight runs in the active scene.
// Left out: image and map generation, and actions of other game systems. A step that the world
// does not allow reports "skipped" with the reason instead of failing.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = 'zz-mcp-check';
const withReload = process.argv.includes('--reload');
const withUpload = process.argv.includes('--upload');
const onlyWorld = process.argv.find(arg => arg.startsWith('--world='))?.slice('--world='.length);

const transport = new StdioClientTransport({
  command: 'node',
  args: [path.join(root, 'packages/mcp-server/dist/index.js')],
});
const client = new Client({ name: 'live-check', version: '1.0.0' });
await client.connect(transport);

const results = [];
const leftovers = [];

class Skip extends Error {}

async function call(tool, action, params = {}) {
  const response = await client.callTool({ name: tool, arguments: { action, params } });
  const text = (response.content ?? []).map(part => part.text ?? '').join('\n');
  if (response.isError) throw new Error(text.replace(/^Error: /, ''));
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** At once, so that a run that is stopped still shows how far it came. */
const print = r => console.log(`${r.status.padEnd(5)} ${r.name.padEnd(58)}  ${r.detail}`);
async function step(name, run) {
  const from = Date.now();
  const count = results.length;
  try {
    const detail = await run();
    results.push({ name, status: 'pass', detail: typeof detail === 'string' ? detail : '' });
  } catch (error) {
    if (error instanceof Skip) results.push({ name, status: 'skip', detail: error.message });
    else
      results.push({ name, status: 'FAIL', detail: String(error.message ?? error).slice(0, 220) });
  }
  const seconds = (Date.now() - from) / 1000;
  if (seconds >= 2) results[count].detail += ` [${seconds.toFixed(1)} s]`;
  print(results[count]);
}

const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const skip = reason => {
  throw new Skip(reason);
};

// --- what the world is ---------------------------------------------------------------------
let caps;
// The bridge reconnects on a timer after the server starts, so wait for it for a while.
const waitUntil = Date.now() + 300_000;
let lastError = '';
while (!caps && Date.now() < waitUntil) {
  try {
    const answer = await call('world', 'capabilities');
    if (answer?.system?.id && answer?.accessLevel?.id) caps = answer;
    else lastError = 'no system or access level in the answer';
  } catch (error) {
    lastError = String(error.message ?? error);
  }
  if (!caps) await new Promise(resolve => setTimeout(resolve, 3000));
}
if (caps) {
  results.push({
    name: 'world.capabilities',
    status: 'pass',
    detail: `${caps.system.id} ${caps.system.version}, access: ${caps.accessLevel.label}`,
  });
} else {
  console.log(`The bridge did not answer within 5 minutes: ${lastError.slice(0, 200)}`);
  console.log('Is Foundry open with the bridge connected?');
  await client.close();
  process.exit(1);
}
if (onlyWorld) {
  const info = await call('world', 'info');
  if (info?.id !== onlyWorld) {
    console.log(`The connected world is "${info?.id}", not "${onlyWorld}". Nothing was changed.`);
    await client.close();
    process.exit(1);
  }
}
const system = caps.system.id;
const canWrite = caps.accessLevel.allows.includes('write');
const canDelete = caps.accessLevel.allows.includes('delete');

await step('world.info', async () => {
  const info = await call('world', 'info');
  expect(info?.id || info?.world?.id || JSON.stringify(info).includes('id'), 'no world id');
});

for (const tool of [
  'world',
  'documents',
  'actors',
  'compendium',
  'scenes',
  'tokens',
  'combat',
  'chat',
  'journals',
  'modules',
  'settings',
  'time',
  'audio',
  'macros',
  'images',
  'diagnostics',
  'ui',
]) {
  await step(`${tool}.describe`, async () => {
    const d = await call(tool, 'describe');
    expect(Array.isArray(d.actions) && d.actions.length > 0, 'no actions');
    expect(d.system === system, `describes ${d.system}, world is ${system}`);
    return `${d.actions.length} actions`;
  });
}

// --- documents.schema ---------------------------------------------------------------------------
let schema;
await step('documents.schema (overview)', async () => {
  schema = await call('documents', 'schema');
  expect(schema.system === system, 'wrong system');
  expect(schema.types?.Actor?.subtypes?.length > 0, 'no actor subtypes');
  expect(schema.types?.Actor?.embedded?.includes('Item'), 'actors do not list Item as embedded');
  expect(schema.kinds?.spells || schema.kinds?.inventory, 'no kinds');
  return `kinds: ${Object.keys(schema.kinds).join(', ')}`;
});
await step('documents.schema (Item, a subtype)', async () => {
  const subtype = schema?.kinds?.spells?.[0] ?? schema?.types?.Item?.subtypes?.[0];
  if (!subtype) skip('no item subtype');
  const r = await call('documents', 'schema', { type: 'Item', subtype });
  expect(r.system || r.fields, 'no fields');
  expect(JSON.stringify(r).length < 30_000, `schema answer too large: ${JSON.stringify(r).length}`);
  return `${subtype}: ${JSON.stringify(r).length} characters`;
});
await step('documents.schema (Actor npc)', async () => {
  const subtypes = schema?.types?.Actor?.subtypes ?? [];
  const subtype = subtypes.find(s => s === 'npc') ?? subtypes[0];
  const r = await call('documents', 'schema', { type: 'Actor', subtype });
  expect(r.fields && r.subtypes, 'no fields');
  expect(JSON.stringify(r).length < 30_000, `schema answer too large: ${JSON.stringify(r).length}`);
  return `${subtype}: ${JSON.stringify(r).length} characters`;
});

// --- reads ----------------------------------------------------------------------------------
let hasScene = false;
await step('scenes.list', async () => {
  const r = await call('scenes', 'list');
  hasScene = Array.isArray(r) ? r.length > 0 : JSON.stringify(r).length > 10;
  return hasScene ? 'has scenes' : 'no scenes';
});
await step('scenes.current', async () => {
  if (!hasScene) skip('the world has no scene');
  await call('scenes', 'current');
});
await step('compendium.packs', async () => {
  const r = await call('compendium', 'packs');
  expect(r.packs?.length > 0, 'no packs');
  const filtered = await call('compendium', 'packs', { type: 'Item' });
  expect(
    filtered.packs.every(p => p.type === 'Item'),
    'type filter does not filter'
  );
  return `${r.total} packs`;
});
await step('compendium.search', () => call('compendium', 'search', { query: 'dr', limit: 3 }));
await step('compendium.find-creatures', async () => {
  const r = await call('compendium', 'find-creatures', { limit: 3 });
  expect(r.creatures?.length >= 0, 'no creature answer');
});
await step('documents.list (Actor, paged)', async () => {
  const r = await call('documents', 'list', { type: 'Actor', limit: 2 });
  expect(r.hasMore !== undefined && r.total !== undefined, 'no paging fields');
  return `total ${r.total}`;
});
await step('journals.list', () => call('journals', 'list'));
await step('journals.search', () => call('journals', 'search', { searchQuery: 'a' }));
await step('documents.list (Playlist)', () => call('documents', 'list', { type: 'Playlist' }));
await step('documents.list (RollTable)', () => call('documents', 'list', { type: 'RollTable' }));
await step('tokens.list-conditions', () => call('tokens', 'list-conditions'));
await step('actors.list-ownership', () => call('actors', 'list-ownership', {}));
await step('documents.list (Item)', () => call('documents', 'list', { type: 'Item' }));

// --- modules ----------------------------------------------------------------------------------
let installed;
await step('modules.list', async () => {
  installed = await call('modules', 'list', { limit: 500 });
  expect(installed.total > 0 && installed.modules.length > 0, 'no modules');
  const bridge = installed.modules.find(m => m.id === 'foundry-mcp-bridge');
  expect(bridge?.active === true, 'the bridge module is not listed as running');
  const running = await call('modules', 'list', { active: true, limit: 500 });
  expect(
    running.modules.every(m => m.active),
    'active filter does not filter'
  );
  return `${installed.total} installed, ${installed.activeCount} running, ${installed.pendingReload} waiting for a reload`;
});
await step('modules.get', async () => {
  const r = await call('modules', 'get', { id: 'foundry-mcp-bridge' });
  expect(r.version && r.relationships && Array.isArray(r.dependents), 'incomplete answer');
});
await step('modules.set-active refuses to switch off the bridge', async () => {
  if (!canWrite) skip('read only');
  try {
    await call('modules', 'set-active', { id: 'foundry-mcp-bridge', active: false });
  } catch (error) {
    expect(/connection to this tool/.test(error.message), `unexpected refusal: ${error.message}`);
    return 'refused as expected';
  }
  throw new Error('the bridge module was switched off');
});
await step('modules.set-active to the state a module already has changes nothing', async () => {
  if (!canWrite) skip('read only');
  const library = installed?.modules?.find(
    m => m.active && !m.pendingReload && m.id !== 'foundry-mcp-bridge'
  );
  if (!library) skip('no running module to ask about');
  const r = await call('modules', 'set-active', { id: library.id, active: true });
  expect(r.reloadRequired === false && r.changed.length === 0, 'it changed something');
  return library.id;
});

// --- settings ---------------------------------------------------------------------------------
let someSetting;
await step('settings.list', async () => {
  const r = await call('settings', 'list', { limit: 500 });
  expect(r.total > 0 && r.settings.length > 0, 'no settings');
  expect(
    r.settings.every(s => s.key && s.scope),
    'a setting without key or scope'
  );
  someSetting = r.settings.find(
    s =>
      !s.key.startsWith('foundry-mcp-bridge.') &&
      !s.key.startsWith('core.moduleConfiguration') &&
      !s.key.startsWith('core.permissions') &&
      s.value !== '[hidden]' &&
      (typeof s.value === 'boolean' || typeof s.value === 'number')
  );
  const ns = await call('settings', 'list', { namespace: 'core', limit: 500 });
  expect(
    ns.settings.every(s => s.key.startsWith('core.')),
    'namespace filter does not filter'
  );
  return `${r.total} settings`;
});
await step('settings.get', async () => {
  if (!someSetting) skip('no simple setting to read');
  const r = await call('settings', 'get', { key: someSetting.key });
  expect(r.key === someSetting.key && 'default' in r, 'incomplete answer');
});
await step('settings.get says the bridge settings cannot be changed here', async () => {
  const r = await call('settings', 'get', { key: 'foundry-mcp-bridge.accessLevel' });
  expect(r.changeable === false, 'the access level is changeable through the tool');
});
await step('settings.set refuses the bridge settings, the module list and secrets', async () => {
  if (!canWrite) skip('read only');
  for (const key of [
    'foundry-mcp-bridge.accessLevel',
    'foundry-mcp-bridge.allowExecute',
    'core.moduleConfiguration',
  ]) {
    try {
      await call('settings', 'set', { key, value: key.endsWith('Configuration') ? {} : 'full' });
    } catch (error) {
      continue;
    }
    throw new Error(`${key} was changed`);
  }
  return 'all refused';
});
await step('settings.set to the value a setting already has changes nothing', async () => {
  if (!canWrite) skip('read only');
  if (!someSetting) skip('no simple setting to change');
  const r = await call('settings', 'set', { key: someSetting.key, value: someSetting.value });
  expect(JSON.stringify(r.from) === JSON.stringify(r.to), 'the value changed');
  return someSetting.key;
});

// --- compendium entries of every document type -------------------------------------------------
// Worlds rarely have Scene, Playlist, Cards or Adventure packs, so the check makes its own: one
// small world pack per type, with one entry created straight in the pack (no world document is
// made). The packs are deleted at the end.
const FIXTURE_PACKS = [
  { type: 'Scene', entry: { name: `${PREFIX}-scene` } },
  { type: 'Playlist', entry: { name: `${PREFIX}-playlist-entry` } },
  { type: 'Cards', entry: { name: `${PREFIX}-deck`, type: 'deck' } },
  { type: 'Adventure', entry: { name: `${PREFIX}-adventure` } },
];
const packNameOf = type => `${PREFIX}-${type.toLowerCase()}`;
const fixturePackTypes = [];
async function deleteFixturePack(type) {
  await call('compendium', 'delete-pack', {
    identifier: `world.${packNameOf(type)}`,
    confirmDelete: true,
  });
}
if (canWrite) {
  await step('fixture packs: a Scene, Playlist, Cards and Adventure entry', async () => {
    const made = [];
    for (const { type, entry } of FIXTURE_PACKS) {
      if (canDelete) {
        try {
          await deleteFixturePack(type); // a leftover of an earlier run
        } catch {
          // not there
        }
      }
      try {
        let reused = false;
        try {
          await call('compendium', 'create-pack', {
            label: `${PREFIX} ${type}`,
            type,
            name: packNameOf(type),
          });
        } catch (error) {
          // a leftover of an earlier run that could not be deleted: use it
          if (!/already exists/.test(String(error.message))) throw error;
          reused = true;
        }
        fixturePackTypes.push(type);
        const packId = `world.${packNameOf(type)}`;
        const existing = reused
          ? await call('documents', 'list', { type, pack: packId, limit: 1 })
          : null;
        if (existing?.total > 0) {
          made.push(`${type} (reused)`);
          continue;
        }
        const r = await call('documents', 'create', { type, pack: packId, data: entry });
        expect(
          r?.created?.length === 1,
          `${type} entry not created: ${JSON.stringify(r).slice(0, 120)}`
        );
        made.push(type);
      } catch (error) {
        throw new Error(`${type}: ${String(error.message ?? error).slice(0, 150)}`);
      }
    }
    return made.join(', ');
  });
} else {
  results.push({ name: 'fixture packs', status: 'skip', detail: 'read only' });
}

const DOCUMENT_TYPES = [
  'Item',
  'Actor',
  'JournalEntry',
  'RollTable',
  'Scene',
  'Macro',
  'Playlist',
  'Cards',
  'Adventure',
];
const sample = {};
async function firstEntry(type) {
  if (type in sample) return sample[type];
  sample[type] = null;
  const listed = (await call('compendium', 'packs', { type })).packs ?? [];
  const mine = `world.${PREFIX}`;
  const packs = [...listed].sort(
    (a, b) => Number(b.id.startsWith(mine)) - Number(a.id.startsWith(mine))
  );
  for (const pack of packs.slice(0, 5)) {
    const r = await call('documents', 'list', { type, pack: pack.id, limit: 1 });
    const entry = r.documents?.[0];
    if (entry) {
      sample[type] = { packId: pack.id, itemId: entry.id, name: entry.name };
      break;
    }
  }
  return sample[type];
}
for (const type of DOCUMENT_TYPES) {
  await step(`compendium.get (${type})`, async () => {
    const found = await firstEntry(type);
    if (!found) skip(`no ${type} pack with entries in this world`);
    const full = await call('compendium', 'get', { packId: found.packId, itemId: found.itemId });
    expect(full && typeof full === 'object' && !full.error, 'no entry returned');
    if (type !== 'Item' && type !== 'Actor') {
      expect(full.documentName === type, `documentName is ${full.documentName}, expected ${type}`);
    }
    const compact = await call('compendium', 'get', {
      packId: found.packId,
      itemId: found.itemId,
      compact: true,
    });
    // Compact adds only the mode label, so allow a few characters of slack.
    expect(
      JSON.stringify(compact).length <= JSON.stringify(full).length + 20,
      'compact is longer than full'
    );
    return `${found.name} (${found.packId})`;
  });
}
await step('documents.get (a pack entry)', async () => {
  const found = await firstEntry('Item');
  if (!found) skip('no Item pack');
  const r = await call('documents', 'get', {
    type: 'Item',
    pack: found.packId,
    id: found.itemId,
    fields: ['name', 'type'],
  });
  expect(r.data?.name === found.name, 'wrong entry');
});

// --- access guard ---------------------------------------------------------------------------
await step('guard: delete is refused below full access', async () => {
  if (canDelete) skip('world is at full access');
  try {
    await call('documents', 'delete', { type: 'Actor', id: 'does-not-exist' });
  } catch (error) {
    expect(/Full access/.test(error.message), `unexpected refusal: ${error.message}`);
    return 'refused as expected';
  }
  throw new Error('delete was not refused');
});
await step('guard: write is refused at read only', async () => {
  if (canWrite) skip('world allows writing');
  try {
    await call('documents', 'update', { type: 'Actor', id: 'x', data: { name: 'x' } });
  } catch (error) {
    expect(/write access/.test(error.message), `unexpected refusal: ${error.message}`);
    return 'refused as expected';
  }
  throw new Error('write was not refused');
});
await step('image-generation is refused while switched off', async () => {
  if (caps.imageGenerationEnabled) skip('image generation is on');
  try {
    await call('images', 'status', { job_id: 'x' });
  } catch (error) {
    expect(/off/.test(error.message), `unexpected refusal: ${error.message}`);
    return 'refused as expected';
  }
  throw new Error('was not refused');
});

// --- leftovers of earlier runs (only with delete access) ----------------------------------------
const FOLDER_TYPES = [
  'Item',
  'Actor',
  'JournalEntry',
  'RollTable',
  'Scene',
  'Macro',
  'Playlist',
  'Cards',
];
const IMPORT_FOLDER = `${PREFIX}-import`;
async function deleteByName(type, startsWith) {
  const r = await call('documents', 'list', { type, query: startsWith, limit: 200 });
  const ids = (r.documents ?? []).filter(d => d.name?.startsWith(startsWith)).map(d => d.id);
  if (ids.length) await call('documents', 'delete', { type, id: ids, confirm: true });
  return ids.length;
}
async function deleteFolder(type, folder) {
  await call('documents', 'delete', {
    type: 'Folder',
    subtype: type,
    folder,
    deleteContents: true,
    confirm: true,
  });
}
if (canDelete) {
  await step('clean up leftovers of earlier runs', async () => {
    const removed = [];
    for (const type of FOLDER_TYPES) {
      const n = await deleteByName(type, PREFIX);
      if (n) removed.push(`${n} ${type}`);
    }
    for (const type of FOLDER_TYPES) {
      for (const name of ['import', 'folder', 'inner2', 'quests', 'campaign']) {
        const folder = `${PREFIX}-${name}`;
        try {
          await deleteFolder(type, folder);
          removed.push(`${type} folder`);
        } catch {
          // not there
        }
      }
    }
    return removed.length ? `removed ${removed.join(', ')}` : 'nothing to remove';
  });
}

// --- the chat before the writes, to remove the cards of this run at the end ------------------------
const messageIds = async () =>
  (
    await call('macros', 'run-script', { code: 'return game.messages.map(m => m.id);' }).catch(
      () => undefined
    )
  )?.result;
const messagesBefore = await messageIds();

// --- writes: create, change, delete ---------------------------------------------------------
const created = [];
const track = (type, id) => created.push({ type, id });

let actorId;
const actorName = `${PREFIX}-actor`;
await step('documents.create (Actor)', async () => {
  if (!canWrite) skip('read only');
  const subtypes = schema?.types?.Actor?.subtypes ?? [];
  const subtype = subtypes.includes('npc') ? 'npc' : subtypes[0];
  const r = await call('documents', 'create', {
    type: 'Actor',
    data: { name: actorName, type: subtype },
  });
  actorId = r.created?.[0]?.id;
  expect(actorId, 'no id in the answer');
  track('Actor', actorId);
});
await step('actors.get', async () => {
  if (!actorId) skip('no test actor');
  await call('actors', 'get', { identifier: actorName });
});
await step('documents.update (Actor)', async () => {
  if (!actorId) skip('no test actor');
  await call('documents', 'update', {
    type: 'Actor',
    id: actorId,
    data: { name: `${actorName}-renamed` },
  });
  const r = await call('documents', 'get', { type: 'Actor', id: actorId, fields: ['name'] });
  expect(r.data?.name === `${actorName}-renamed`, 'rename not visible');
});
await step('documents (an item on the actor: create, list by kind, update, delete)', async () => {
  if (!actorId) skip('no test actor');
  const parent = { type: 'Actor', id: actorId };
  const c = await call('documents', 'create', {
    type: 'Item',
    kind: 'inventory',
    parent,
    data: { name: `${PREFIX}-item`, type: 'equipment' },
  });
  const itemId = c.created?.[0]?.id;
  expect(itemId, 'item not created');
  const l = await call('documents', 'list', {
    type: 'Item',
    kind: 'inventory',
    parent,
    query: PREFIX,
  });
  expect(
    l.documents.some(d => d.id === itemId),
    'item not listed under inventory'
  );
  await call('documents', 'update', {
    type: 'Item',
    id: itemId,
    parent,
    data: { name: `${PREFIX}-item-2` },
  });
  if (!canDelete) skip('item created and changed; cannot delete below full access');
  await call('documents', 'delete', { type: 'Item', id: itemId, parent });
  const after = await call('documents', 'list', { type: 'Item', parent, query: PREFIX });
  expect(after.total === 0, 'item still there');
});
await step('documents (an effect on the actor)', async () => {
  if (!actorId) skip('no test actor');
  try {
    const r = await call('documents', 'create', {
      type: 'ActiveEffect',
      parent: { type: 'Actor', id: actorId },
      data: { name: `${PREFIX}-effect` },
    });
    expect(r.created?.length === 1, 'effect not created');
  } catch (error) {
    // PF2e models effects as items and may decline an ActiveEffect on an actor.
    if (system !== 'pf2e') throw error;
    return `pf2e: ${String(error.message).slice(0, 80)}`;
  }
});

await step('documents (a playlist and a sound)', async () => {
  if (!canWrite) skip('read only');
  const r = await call('documents', 'create', {
    type: 'Playlist',
    data: { name: `${PREFIX}-playlist` },
  });
  const id = r.created?.[0]?.id;
  expect(id, 'playlist not created');
  track('Playlist', id);
  await call('documents', 'update', {
    type: 'Playlist',
    id,
    data: { name: `${PREFIX}-playlist-b` },
  });
  const sound = await call('documents', 'create', {
    type: 'PlaylistSound',
    parent: { type: 'Playlist', id },
    data: { name: `${PREFIX}-sound`, path: 'sounds/none.ogg' },
  });
  expect(sound.created?.length === 1, 'sound not created');
});
await step('documents (a macro)', async () => {
  if (!canWrite) skip('read only');
  const r = await call('documents', 'create', {
    type: 'Macro',
    data: { name: `${PREFIX}-macro`, type: 'script', command: 'return 1;' },
  });
  const id = r.created?.[0]?.id;
  expect(id, 'macro not created');
  track('Macro', id);
  const g = await call('documents', 'get', { type: 'Macro', id, fields: ['command'] });
  expect(g.data?.command === 'return 1;', 'command not stored');
});
await step('documents (a journal: its pages, change a page)', async () => {
  if (!canWrite) skip('read only');
  const r = await call('documents', 'create', {
    type: 'JournalEntry',
    data: {
      name: `${PREFIX}-journal`,
      pages: [{ name: 'One', type: 'text', text: { content: '<p>first</p>' } }],
    },
  });
  const id = r.created?.[0]?.id;
  expect(id, 'journal not created');
  track('JournalEntry', id);
  const parent = { type: 'JournalEntry', id };
  const pages = await call('documents', 'list', { type: 'JournalEntryPage', parent });
  expect(pages.total === 1, 'page not listed');
  await call('documents', 'update', {
    type: 'JournalEntryPage',
    id: pages.documents[0].id,
    parent,
    data: { 'text.content': '<p>second</p>' },
  });
  const got = await call('documents', 'get', {
    type: 'JournalEntryPage',
    id: pages.documents[0].id,
    parent,
    fields: ['text.content'],
  });
  expect(String(got.data?.text?.content).includes('second'), 'page not changed');
});
await step('documents (a roll table) + chat.roll-table', async () => {
  if (!canWrite) skip('read only');
  const r = await call('documents', 'create', {
    type: 'RollTable',
    data: {
      name: `${PREFIX}-table`,
      formula: '1d2',
      results: [
        { type: 'text', text: 'heads', range: [1, 1], weight: 1 },
        { type: 'text', text: 'tails', range: [2, 2], weight: 1 },
      ],
    },
  });
  const id = r.created?.[0]?.id;
  expect(id, 'table not created');
  track('RollTable', id);
  const drawn = await call('chat', 'roll-table', { table: `${PREFIX}-table`, visibility: 'gm' });
  expect(JSON.stringify(drawn).match(/heads|tails/), 'nothing drawn');
});
await step('documents (a scene with a background, and a wall in it)', async () => {
  if (!canWrite) skip('read only');
  const r = await call('documents', 'create', {
    type: 'Scene',
    data: {
      name: `${PREFIX}-scene`,
      width: 1000,
      height: 1000,
      background: { src: 'icons/svg/mystery-man.svg' },
    },
  });
  const id = r.created?.[0]?.id;
  expect(id, 'scene not created');
  track('Scene', id);
  const listed = await call('scenes', 'list');
  const mine = (Array.isArray(listed) ? listed : []).find(s => s.id === id);
  expect(
    mine?.background === 'icons/svg/mystery-man.svg',
    `background not set: ${mine?.background}`
  );
  const parent = { type: 'Scene', id };
  const wall = await call('documents', 'create', {
    type: 'Wall',
    parent,
    data: { c: [0, 0, 200, 0] },
  });
  expect(wall.created?.length === 1, 'wall not created');
  const walls = await call('documents', 'list', { type: 'Wall', parent });
  expect(walls.total === 1, 'wall not listed');
});
await step('documents (a folder: create, rename, move)', async () => {
  if (!canWrite) skip('read only');
  await call('documents', 'create', {
    type: 'Folder',
    subtype: 'Actor',
    folder: `${PREFIX}-folder/inner`,
  });
  const l = await call('documents', 'list', { type: 'Folder', subtype: 'Actor' });
  expect(
    l.folders?.some(f => f.path === `${PREFIX}-folder/inner`),
    'folder not listed'
  );
  await call('documents', 'update', {
    type: 'Folder',
    subtype: 'Actor',
    folder: `${PREFIX}-folder/inner`,
    data: { name: `${PREFIX}-inner2` },
  });
  await call('documents', 'update', {
    type: 'Folder',
    subtype: 'Actor',
    folder: `${PREFIX}-folder/${PREFIX}-inner2`,
    data: { parent: null },
  });
});

await step('actors.place + tokens + documents (Token)', async () => {
  if (!actorId) skip('no test actor');
  if (!hasScene) skip('the world has no scene');
  const r = await call('actors', 'place', { actorIds: [actorId], placement: 'center' });
  const tokenId = r.tokenIds?.[0];
  expect(tokenId, 'no token id');
  const sceneId = (await call('scenes', 'current', {})).id;
  const t = await call('tokens', 'get', { tokenId });
  expect(t.id === tokenId, 'token not read');
  await call('tokens', 'move', { tokenId, x: 300, y: 300, animate: false });
  await call('documents', 'update', {
    type: 'Token',
    id: tokenId,
    parent: { type: 'Scene', id: sceneId },
    data: { rotation: 45 },
  });
  if (!canDelete) skip('token placed, moved and changed; cannot delete below full access');
  await call('documents', 'delete', {
    type: 'Token',
    id: tokenId,
    parent: { type: 'Scene', id: sceneId },
  });
});

await step('chat.post (GM, html, whispered)', async () => {
  if (!canWrite) skip('read only');
  if (!messagesBefore) skip('scripts are not allowed, so the message would stay');
  const content = `${PREFIX}: <b>live check</b>`;
  const me = await call('macros', 'run-script', { code: 'return game.user.name;' });
  await call('chat', 'post', { content, html: true, whisperTo: [me.result] });
  const { events } = await call('chat', 'get-messages', { limit: 5, includeText: 'all' });
  const mine = events.find(e => e.text?.includes(`${PREFIX}: live check`));
  expect(mine, 'the message is not in the chat log');
  expect(mine.visibility === 'whisper', `the message is ${mine.visibility}, not a whisper`);
});

// --- a fight, in a scene of its own ---------------------------------------------------------------
const fight = { orcs: [] };
const questFolders = [];
const inFight = { sceneIdentifier: `${PREFIX}-arena` };
const fightStep = (name, run) =>
  step(name, async () => {
    if (!canDelete) skip('needs full access, to clean up');
    if (fight.blocked) skip(fight.blocked);
    return run();
  });
/** These actions answer a refusal with { success: false, error }. */
const fightCall = async (action, params) => {
  const answer = await call('combat', action, params);
  if (answer?.success === false) throw new Error(answer.error);
  return answer;
};
/** The rolls in chat that `run` caused, and how many users each is whispered to (0: everybody). */
const rollCards = async run => {
  // By id, not by time: this machine's clock and the server's need not agree.
  const read = async known => {
    const code = `const known = new Set(${JSON.stringify(known)});
      return game.messages.filter(m => m.rolls.length && !known.has(m.id))
        .map(m => ({ id: m.id, whisper: m.whisper.length, blind: m.blind }));`;
    return (await call('macros', 'run-script', { code }).catch(() => undefined))?.result;
  };
  const known = (await read([]))?.map(m => m.id);
  const answer = await run();
  return { answer, cards: known && (await read(known)) };
};
const refuses = async (pattern, run) => {
  try {
    await run();
  } catch (error) {
    expect(pattern.test(error.message), `unexpected error: ${error.message}`);
    return;
  }
  throw new Error(`accepted, but ${pattern} was expected`);
};
/** The combatants of an answer by token id. */
const byToken = answer => new Map(answer.combat.combatants.map(c => [c.tokenId, c]));
const hpAfter = answer => answer.results.map(r => r.after.value);

await fightStep('combat.status (no fight yet)', async () => {
  fight.blocked = 'the arena could not be set up';
  if (hasScene && (await fightCall('status').catch(() => null))?.combat) {
    fight.blocked = 'a fight is running in the active scene';
    skip(fight.blocked);
  }
  const { windows } = await call('ui', 'windows');
  fight.windows = windows.map(w => w.id);
  const npc = (schema.types?.Actor?.subtypes ?? []).includes('npc') ? 'npc' : undefined;
  if (!npc) {
    fight.blocked = 'this system has no npc actors';
    skip(fight.blocked);
  }
  const attributes = { hp: { value: 30, max: 30 } };
  if (system === 'pf2e') attributes.weaknesses = [{ type: 'fire', value: 5 }];
  const actors = await call('documents', 'create', {
    type: 'Actor',
    data: ['orc', 'hero'].map(n => ({
      name: `${PREFIX}-${n}`,
      type: npc,
      // pf2e takes the side of a token from its actor.
      system: {
        attributes,
        ...(system === 'pf2e' && n === 'hero' ? { details: { alliance: 'party' } } : {}),
      },
    })),
  });
  // By name: the answer need not have the order of the request.
  const idsOf = (answer, n) =>
    answer.created.filter(d => d.name.startsWith(`${PREFIX}-${n}`)).map(d => d.id);
  const [orc] = idsOf(actors, 'orc');
  const [hero] = idsOf(actors, 'hero');
  track('Actor', orc);
  track('Actor', hero);
  const scene = await call('documents', 'create', {
    type: 'Scene',
    data: { name: inFight.sceneIdentifier, width: 1000, height: 1000 },
  });
  fight.scene = scene.created[0].id;
  track('Scene', fight.scene);
  const token = (n, actorId, x, disposition) => ({
    name: `${PREFIX}-${n}`,
    actorId,
    x,
    y: 200,
    disposition,
    actorLink: false,
  });
  const tokens = await call('documents', 'create', {
    type: 'Token',
    parent: { type: 'Scene', id: fight.scene },
    data: [token('orc', orc, 200, -1), token('orc', orc, 400, -1), token('hero', hero, 600, 1)],
  });
  fight.orcs = idsOf(tokens, 'orc');
  [fight.hero] = idsOf(tokens, 'hero');
  expect(fight.orcs.length === 2 && fight.hero, 'tokens not created');
  const status = await fightCall('status', inFight);
  expect(status.success && status.combat === null, 'a new scene has a fight');
  fight.blocked = undefined;
});
await fightStep('combat.add (by side, by token, not twice)', async () => {
  const hostile = await fightCall('add', { ...inFight, include: 'hostile' });
  fight.combat = hostile.combat?.id;
  expect(fight.combat, 'no fight was created');
  expect(
    [...byToken(hostile).keys()].sort().join() === [...fight.orcs].sort().join(),
    'hostile did not add exactly the two orcs'
  );
  for (let i = 0; i < 2; i++) {
    const r = await fightCall('add', { ...inFight, targets: [fight.hero] });
    expect(r.combat.id === fight.combat, 'a second fight was created');
    expect(r.combat.combatants.length === 3, `${r.combat.combatants.length} combatants, not 3`);
  }
  await refuses(/targets or include/, () => fightCall('add', inFight));
});
await fightStep('combat.initiative (set and roll)', async () => {
  const set = await fightCall('initiative', {
    ...inFight,
    mode: 'set',
    targets: [fight.hero],
    initiative: 99,
  });
  expect(byToken(set).get(fight.hero).initiative === 99, 'initiative not set');
  await refuses(/needs initiative/, () =>
    fightCall('initiative', { ...inFight, mode: 'set', targets: [fight.hero] })
  );
  const { answer: rolled, cards } = await rollCards(() =>
    fightCall('initiative', { ...inFight, mode: 'roll', who: 'all' })
  );
  const all = byToken(rolled);
  expect(
    fight.orcs.every(id => typeof all.get(id).initiative === 'number'),
    'the orcs have no initiative'
  );
  expect(all.get(fight.hero).initiative === 99, 'rolling changed an initiative that was set');
  expect(rolled.combat.combatants[0].tokenId === fight.hero, 'not sorted by initiative');
  if (!cards) return 'who sees the rolls was not checked: scripts are not allowed';
  expect(cards.length > 0 && cards.every(c => c.whisper > 0), 'players can see the rolls');
  return `${cards.length} rolls, GM only`;
});
await fightStep('chat.gm-roll stays hidden from the players', async () => {
  const roll = { rollType: 'save', key: system === 'pf2e' ? 'will' : 'wis' };
  if (!['pf2e', 'dnd5e'].includes(system)) skip('only for pf2e and dnd5e');
  for (const visibility of ['blind', 'gm', 'none']) {
    for (const what of [
      { formula: '1d20', flavor: PREFIX },
      { ...roll, ...inFight, targets: [fight.hero] },
    ]) {
      const { answer: r, cards } = await rollCards(() =>
        call('chat', 'gm-roll', { ...what, visibility })
      );
      if (r.success === false) throw new Error(r.error);
      if (!cards) skip('scripts are not allowed');
      const name = `${what.formula ?? what.rollType} (${visibility})`;
      expect(cards.length === (visibility === 'none' ? 0 : 1), `${name}: ${cards.length} cards`);
      expect(
        cards.every(c => c.whisper > 0 && c.blind === (visibility === 'blind')),
        `${name} is visible to the players`
      );
    }
  }
});
await fightStep('combat.advance (begin, turns, rounds)', async () => {
  const go = async to => (await fightCall('advance', { ...inFight, to })).combat;
  const at = c => `${c.round}/${c.turn}`;
  const who = c => c.combatants.map(x => `${x.name.slice(-8)} ${x.initiative}`).join(', ');
  const path = [];
  const begun = await go('begin');
  expect(begun.started && at(begun) === '1/0', `begin is at ${at(begun)}`);
  expect(begun.combatants.find(c => c.current)?.tokenId === fight.hero, 'the highest is not first');
  for (const [to, where] of [
    ['next-turn', '1/1'],
    ['previous-turn', '1/0'],
    ['next-round', '2/0'],
    ['previous-round', '1/0'],
    ['next-turn', '1/1'],
    ['next-turn', '1/2'],
    ['next-turn', '2/0'],
  ]) {
    const c = await go(to);
    path.push(`${to} ${at(c)}`);
    // Going back a round lands on its last turn in some versions; only the round is fixed.
    const ok = to === 'previous-round' ? c.round === 1 : at(c) === where;
    expect(ok, `not ${where}: ${path.join(', ')} (${who(c)})`);
    if (to === 'previous-round' && c.turn !== 0) {
      for (let turn = c.turn; turn > 0; turn--) await go('previous-turn');
    }
  }
});
await fightStep('combat.apply-damage', async () => {
  const [orc, other] = fight.orcs;
  const hit = (amount, more = {}) =>
    fightCall('apply-damage', { ...inFight, targets: [orc], amount, ...more });
  expect(hpAfter(await hit(7))[0] === 23, 'untyped damage is wrong');
  expect(hpAfter(await hit(5, { multiplier: 0.5 }))[0] === 21, 'half damage is not rounded down');
  expect(
    hpAfter(await hit(100, { type: 'healing' }))[0] === 30,
    'healing does not stop at the maximum'
  );
  const temp = await hit(5, { type: 'temphp' });
  expect(temp.results[0].after.temp === 5, 'no temporary HP');
  const soaked = await hit(8);
  expect(
    soaked.results[0].after.value === 27 && soaked.results[0].after.temp === 0,
    'temporary HP did not soak the damage'
  );
  if (system === 'pf2e') {
    expect(hpAfter(await hit(10, { type: 'fire' }))[0] === 12, 'weakness to fire 5 did not count');
  }
  const status = byToken(await fightCall('status', inFight));
  expect(status.get(other).hp.value === 30, 'the other orc was hurt as well');
  // Some modules number tokens that share a name; then there is nothing ambiguous to refuse.
  const names = fight.orcs.map(id => status.get(id).name);
  if (names[0] === names[1]) {
    const both = { targets: [names[0]] };
    await refuses(/ambiguous/, () => hit(1, both));
    const all = await hit(1, { ...both, allMatches: true });
    expect(all.results.length === 2, 'allMatches missed one');
  }
  await refuses(/Unknown type/, () => hit(1, { type: 'no-such-type' }));
  const down = await fightCall('apply-damage', { ...inFight, targets: [other], amount: 99 });
  expect(down.results[0].down && down.results[0].after.value === 0, 'not down at 0 HP');
});
await fightStep('combat.defeated (on and off)', async () => {
  const [orc] = fight.orcs;
  const on = await fightCall('defeated', { ...inFight, targets: [orc] });
  expect(byToken(on).get(orc).defeated === true, 'not defeated');
  expect(byToken(on).get(fight.hero).defeated === false, 'the hero is defeated too');
  const off = await fightCall('defeated', { ...inFight, targets: [orc], defeated: false });
  expect(byToken(off).get(orc).defeated === false, 'still defeated');
});
await fightStep('combat.remove', async () => {
  const [orc] = fight.orcs;
  const r = await fightCall('remove', { ...inFight, targets: [orc] });
  expect(!byToken(r).has(orc) && r.combat.combatants.length === 2, 'not removed');
  await refuses(/not in the combat/, () => fightCall('remove', { ...inFight, targets: [orc] }));
});
await fightStep('combat.end', async () => {
  const r = await fightCall('end', inFight);
  expect(r.success && r.combat === null, 'the answer still has a fight');
  expect((await fightCall('status', inFight)).combat === null, 'the fight is still there');
  await refuses(/No combat/, () => fightCall('end', inFight));
  fight.ended = true;
});
if (fight.combat) {
  if (!fight.ended) {
    await fightCall('end', inFight).catch(error => {
      if (!/No combat/.test(error.message)) leftovers.push(`combat ${fight.combat}`);
    });
  }
  // Systems and modules open windows (XP) and post cards (initiative, turns, damage) for a fight.
  await new Promise(resolve => setTimeout(resolve, 2500));
  const { windows } = await call('ui', 'windows');
  for (const w of windows.filter(w => !fight.windows.includes(w.id))) {
    await call('ui', 'close', { window: w.id }).catch(() => undefined);
  }
}

// --- the arena on the GM's screen: tokens, items, scene effects, the chat log -----------------------
// Viewing a scene changes only what this GM browser shows. Making it the active one moves every
// player there, so that happens only while no player is logged in.
let gmView;
await fightStep('scenes.activate (view, and activate when no player is online)', async () => {
  const look = async () =>
    (
      await call('macros', 'run-script', {
        code: `return { viewed: canvas.scene?.id, active: game.scenes.active?.id,
          players: game.users.filter(u => u.active && !u.isGM).length };`,
      }).catch(() => skip('scripts are not allowed, so the view could not be put back'))
    ).result;
  const before = await look();
  const go = (scene, mode) => call('scenes', 'activate', { scene_identifier: scene, mode });
  await go(inFight.sceneIdentifier, 'view');
  gmView = before;
  let now = await look();
  expect(now.viewed === fight.scene, 'the GM browser does not show the scene');
  expect(now.active === before.active, 'viewing a scene moved the players');
  expect((await call('scenes', 'current')).id, 'no current scene');
  if (before.players || !before.active) return 'view only';
  await go(fight.scene, 'activate');
  now = await look();
  expect(now.active === fight.scene, 'the scene is not active');
  await go(before.active, 'activate');
  await go(fight.scene, 'view');
  now = await look();
  expect(now.active === before.active && now.viewed === fight.scene, 'the view was not put back');
});
const viewStep = (name, run) =>
  fightStep(name, () => (gmView ? run() : skip('the test scene is not on screen')));

await viewStep('tokens.toggle-condition (by id and by name)', async () => {
  const [orc] = fight.orcs;
  const { conditions } = await call('tokens', 'list-conditions');
  const raw = conditions.filter(c => /^[A-Z0-9]+\.\w+/.test(c.name)).map(c => c.name);
  expect(raw.length === 0, `names are not translated: ${raw.slice(0, 3).join(', ')}`);
  const frightened = conditions.find(c => c.id === 'frightened');
  if (!frightened) skip('this system has no frightened condition');
  const toggle = (conditionId, active) =>
    call('tokens', 'toggle-condition', { tokenId: orc, conditionId, active });
  const has = async () =>
    (await call('actors', 'creature-card', { target: orc, ...inFight })).conditions.some(c =>
      c.startsWith(frightened.name)
    );
  expect((await toggle('frightened', true)).conditionName === frightened.name, 'wrong name');
  expect(await has(), 'the creature is not frightened');
  await toggle(frightened.name, false);
  expect(!(await has()), 'still frightened after switching it off by name');
  await refuses(/Condition not found/, () => toggle('no-such-condition', true));
});

await viewStep('scenes.ping + pull-players + reset-fog', async () => {
  const point = { x: 300, y: 300 };
  const r = await call('scenes', 'ping', { ...inFight, ...point });
  expect(r.success && r.pull === false && r.point.x === 300, 'no ping');
  const onToken = await call('scenes', 'ping', { ...inFight, target: fight.hero });
  expect(onToken.success && onToken.point.x > 600, 'the ping is not on the token');
  const nowhere = await call('scenes', 'ping', inFight);
  expect(nowhere.success === false, 'a ping without a place was accepted');
  if (gmView.players) return 'pull-players left out: players are online';
  expect((await call('scenes', 'pull-players', { ...inFight, ...point })).pull, 'no pull');
  expect((await call('scenes', 'reset-fog', inFight)).fog === 'reset', 'fog not reset');
});
await fightStep('scenes.list-weather + set-weather', async () => {
  const { weather } = await call('scenes', 'list-weather');
  expect(weather.length > 0 && weather[0].id && weather[0].name, 'no weather listed');
  const stored = async () =>
    (await call('documents', 'get', { type: 'Scene', id: fight.scene, fields: ['weather'] })).data
      ?.weather;
  await call('scenes', 'set-weather', { ...inFight, weather: weather[0].id });
  expect((await stored()) === weather[0].id, 'the weather was not set');
  const wrong = await call('scenes', 'set-weather', { ...inFight, weather: 'no-such-weather' });
  expect(wrong.success === false, 'unknown weather was accepted');
  await call('scenes', 'set-weather', { ...inFight, weather: '' });
  expect(!(await stored()), 'the weather was not cleared');
});

await fightStep('actors.creature-card (a token, and a compendium entry)', async () => {
  const card = await call('actors', 'creature-card', { target: fight.hero, ...inFight });
  if (card.success === false) throw new Error(card.error);
  expect(card.tokenId === fight.hero && card.hp?.max === 30, 'not the card of the token');
  const found = await firstEntry('Actor');
  if (!found) return 'no actor pack';
  const actor = `Compendium.${found.packId}.Actor.${found.itemId}`;
  const full = await call('actors', 'creature-card', { actor });
  if (full.success === false) throw new Error(full.error);
  expect(full.name === found.name && full.ac > 0 && full.hp?.max > 0, 'name, AC or HP is missing');
  const attacks = full.strikes ?? full.actions;
  expect(Array.isArray(attacks), 'no list of attacks');
  if (full.strikes) {
    expect(
      full.strikes.every(s => /^[+-]\d+$/.test(s.toHit) && s.damage),
      'a strike misses its bonus or damage'
    );
  }
  return `${full.name}: AC ${full.ac}, ${attacks.length} attacks`;
});
await step('actors.party-status', async () => {
  const { party, success, error } = await call('actors', 'party-status', { includeFeatures: true });
  if (success === false) throw new Error(error);
  expect(Array.isArray(party), 'no party in the answer');
  expect(
    party.every(p => p.name && 'hp' in p && 'ac' in p),
    'a member misses name, HP or AC'
  );
  return `${party.length} members`;
});

await viewStep('actors.use (a potion and a spell) + chat.get-messages', async () => {
  if (system !== 'pf2e') skip('written for pf2e');
  if (!actorId) skip('no test actor');
  const parent = { type: 'Actor', id: actorId };
  const copy = async (packId, name, data) => {
    const { documents } = await call('documents', 'list', {
      type: 'Item',
      pack: packId,
      query: name,
    });
    const entry = documents?.find(d => d.name === name);
    if (!entry) skip(`${name} is not in ${packId}`);
    const from = { packId, itemId: entry.id };
    const r = await call('documents', 'create', { type: 'Item', parent, from, data });
    return r.created[0].id;
  };
  const read = async (id, field) =>
    (await call('documents', 'get', { type: 'Item', parent, id, fields: [field] })).data?.system;
  const use = (itemIdentifier, more = {}) =>
    call('actors', 'use', { actorIdentifier: actorId, itemIdentifier, waitMs: 1200, ...more });

  const potion = await copy('pf2e.equipment-srd', 'Healing Potion (Minor)', {
    system: { quantity: 2 },
  });
  const shown = await use(potion, { consume: false });
  expect(shown.chatMessages?.length > 0, 'showing the potion posted nothing');
  expect((await read(potion, 'system.quantity')).quantity === 2, 'consume: false used it up');
  const drunk = await use(potion);
  expect((await read(potion, 'system.quantity')).quantity === 1, 'the potion was not consumed');
  expect(drunk.chatMessages?.length > 0, 'drinking the potion posted nothing');

  const entry = await call('documents', 'create', {
    type: 'Item',
    parent,
    data: {
      name: `${PREFIX}-innate`,
      type: 'spellcastingEntry',
      system: { prepared: { value: 'innate' }, tradition: { value: 'divine' } },
    },
  });
  const heal = await copy('pf2e.spells-srd', 'Heal', {
    system: { location: { value: entry.created[0].id, uses: { value: 2, max: 2 } } },
  });
  const cast = await use(heal, { targets: [fight.hero] });
  expect(cast.targeting?.applied?.[0]?.tokenId === fight.hero, 'the target was not set');
  expect((await read(heal, 'system.location')).location.uses.value === 1, 'no use was spent');
  const id = cast.chatMessages?.find(m => m.kind === 'spell-cast')?.id;
  expect(id, 'no spell in the chat');
  const unknown = await use('no such item').catch(error => error.message);
  expect(/not found/.test(unknown), 'an unknown item was accepted');

  const log = await call('chat', 'get-messages', { limit: 20, kinds: ['spell-cast'] });
  expect(
    log.events.every(e => e.kind === 'spell-cast'),
    'kinds is not applied'
  );
  expect(log.events.at(-1)?.id === id, 'the spell is not the last one in the log');
  const older = await call('chat', 'get-messages', { limit: 3, beforeId: id });
  expect(older.count <= 3 && !older.events.some(e => e.id === id), 'beforeId is not applied');
});

await step('chat.request-rolls', async () => {
  if (!canWrite) skip('read only');
  const { ownership } = await call('actors', 'list-ownership', {});
  const player = ownership?.[0]?.ownership?.[0]?.userName;
  if (!player) skip('the world has no players');
  const ask = isPublic =>
    call('chat', 'request-rolls', {
      rollType: 'skill',
      rollTarget: 'perception',
      targetPlayer: player,
      isPublic,
      userConfirmedVisibility: true,
      flavor: PREFIX,
    });
  try {
    expect(/success/.test(await ask(false)), 'the request was not sent');
  } catch (error) {
    if (!/not currently logged in/.test(error.message)) throw error;
    return `${player} is offline: refused as expected`;
  }
  const { events } = await call('chat', 'get-messages', { limit: 5 });
  expect(
    events.some(e => e.visibility === 'whisper'),
    'a private request is not a whisper'
  );
  return `sent to ${player}`;
});

await step('actors.set-ownership + remove-ownership', async () => {
  if (!actorId || !canDelete) skip('no test actor, or no full access');
  const level = async () => {
    const { ownership } = await call('actors', 'list-ownership', { actorIdentifier: actorId });
    return ownership[0].ownership[0];
  };
  const player = (await level())?.userName;
  if (!player) skip('the world has no players');
  const who = { actorIdentifier: actorId, playerIdentifier: player };
  await call('actors', 'set-ownership', { ...who, permissionLevel: 'OBSERVER' });
  expect((await level()).permission === 'OBSERVER', 'not set');
  await call('actors', 'remove-ownership', { ...who, confirmRemoval: true });
  expect((await level()).permission === 'NONE', 'not removed');
});

await step('journals.create-quest + update-quest + link-quest', async () => {
  if (!canWrite) skip('read only');
  const quest = await call('journals', 'create-quest', {
    questTitle: `${PREFIX}-quest`,
    questDescription: 'Find the lost bell of the lighthouse.',
    questType: 'side',
    difficulty: 'easy',
    location: 'Lighthouse',
    folderName: `${PREFIX}-quests`,
    additionalPages: [{ name: 'Clues', content: '<p>first clue</p>' }],
  });
  const { journalId } = quest;
  expect(journalId, 'no journal id');
  track('JournalEntry', journalId);
  questFolders.push(`${PREFIX}-quests`);
  const text = async () =>
    JSON.stringify(await call('journals', 'list', { journalId, includeContent: true }));
  const pages = await call('documents', 'list', {
    type: 'JournalEntryPage',
    parent: { type: 'JournalEntry', id: journalId },
  });
  expect(pages.total === 2, `${pages.total} pages, not 2`);
  expect((await text()).includes('lost bell'), 'the description is not in the journal');
  await call('journals', 'update-quest', {
    journalId,
    newContent: 'The bell rang at midnight.',
    updateType: 'progress',
  });
  let now = await text();
  expect(now.includes('rang at midnight') && now.includes('lost bell'), 'the update lost text');
  await call('journals', 'link-quest', {
    journalId,
    npcName: `${PREFIX}-npc`,
    relationship: 'quest_giver',
  });
  now = await text();
  expect(now.includes(`${PREFIX}-npc`) && now.includes('rang at midnight'), 'the link lost text');
  const search = await call('journals', 'search', { searchQuery: 'rang at midnight' });
  expect(JSON.stringify(search).includes(journalId), 'searching does not find the quest');
});
await step('journals.create-dashboard', async () => {
  if (!canWrite) skip('read only');
  const r = await call('journals', 'create-dashboard', {
    campaignTitle: `${PREFIX}-campaign`,
    campaignDescription: 'A short campaign.',
    template: 'five-part-adventure',
  });
  expect(r.dashboardJournalId, 'no journal id');
  track('JournalEntry', r.dashboardJournalId);
  questFolders.push(`${PREFIX}-campaign`);
  const listed = await call('journals', 'list', {
    journalId: r.dashboardJournalId,
    includeContent: true,
  });
  expect(JSON.stringify(listed).includes('A short campaign'), 'the dashboard is empty');
  return `${r.campaignStructure?.parts?.length} parts`;
});

await step('audio.control (play, stop, one sound, mode)', async () => {
  if (!canWrite) skip('read only');
  const made = await call('documents', 'create', {
    type: 'Playlist',
    data: {
      name: `${PREFIX}-music`,
      sounds: ['a', 'b'].map(name => ({ name, path: 'sounds/none.ogg', volume: 0 })),
    },
  });
  const id = made.created?.[0]?.id;
  expect(id, 'playlist not created');
  track('Playlist', id);
  const control = (command, sound) =>
    call('audio', 'control', { playlist: `${PREFIX}-music`, command, ...(sound ? { sound } : {}) });
  const state = async () => {
    const { data } = await call('documents', 'get', {
      type: 'Playlist',
      id,
      fields: ['playing', 'mode', 'sounds'],
    });
    return { ...data, on: (data.sounds ?? []).filter(s => s.playing).map(s => s.name) };
  };
  await control('play');
  expect((await state()).playing === true, 'not playing');
  await control('stop');
  expect((await state()).playing === false, 'not stopped');
  await control('play-sound', 'b');
  expect((await state()).on.join() === 'b', 'sound b is not the one that plays');
  await control('stop-sound', 'b');
  expect((await state()).on.length === 0, 'sound b still plays');
  const { mode } = await state();
  await control('cycle-mode');
  expect((await state()).mode !== mode, 'the mode did not change');
});

await step('macros.execute', async () => {
  if (!canWrite) skip('read only');
  const made = await call('documents', 'create', {
    type: 'Macro',
    data: { name: `${PREFIX}-run`, type: 'script', command: 'return `${args.word}!`;' },
  });
  track('Macro', made.created[0].id);
  let r;
  try {
    r = await call('macros', 'execute', { macro: `${PREFIX}-run`, args: { word: 'hello' } });
  } catch (error) {
    if (/not allowed|switched off|script and macro/i.test(error.message))
      skip('scripts are not allowed');
    throw error;
  }
  expect(r.result === 'hello!', `the macro returned ${JSON.stringify(r.result)}`);
});

await step('world.permissions', async () => {
  const { worldPermissions } = await call('world', 'permissions');
  expect(Array.isArray(worldPermissions?.PLAYER), 'no permissions of players');
  if (!actorId) return;
  const one = await call('world', 'permissions', { identifier: actorId, documentType: 'Actor' });
  expect(JSON.stringify(one).includes(actorId), 'nothing about the actor asked for');
});
await step('time.status', async () => {
  const r = await call('time', 'status');
  if (r.success === false) {
    expect(/Simple Calendar Reborn is not active/.test(r.error), `unexpected: ${r.error}`);
    return 'refused as expected: Simple Calendar Reborn is not installed';
  }
  expect(['started', 'paused', 'stopped'].includes(r.status), `status is ${r.status}`);
});
await step('images.upload', async () => {
  if (!withUpload) skip('run with --upload; the file stays on the server');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-live-check-'));
  try {
    const file = path.join(dir, `${PREFIX}.png`);
    const dot =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    fs.writeFileSync(file, Buffer.from(dot, 'base64'));
    const r = await call('images', 'upload', { path: file, subfolder: PREFIX });
    expect(r.path?.endsWith('.png'), 'no path in the answer');
    leftovers.push(`the uploaded ${r.path} (Foundry has no way to delete files)`);
    return r.path;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
if (gmView) {
  await call('scenes', 'activate', { scene_identifier: gmView.viewed, mode: 'view' }).catch(error =>
    leftovers.push(`the GM browser still shows the test scene: ${error.message}`)
  );
}

// --- data from a file, flags, diagnostics, windows ----------------------------------------------
await step('documents.create + update from a file', async () => {
  if (!canWrite) skip('read only');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-live-check-'));
  try {
    const file = path.join(dir, 'item.json');
    const note = 'x'.repeat(300_000);
    const subtype = schema?.types?.Item?.subtypes?.[0];
    fs.writeFileSync(
      file,
      JSON.stringify({ name: `${PREFIX}-file`, type: subtype, flags: { world: { note } } })
    );
    const r = await call('documents', 'create', { type: 'Item', file });
    const id = r.created?.[0]?.id;
    expect(id, 'nothing created');
    track('Item', id);
    const g = await call('documents', 'get', { type: 'Item', id, fields: ['flags.world.note'] });
    expect(g.data?.flags?.world?.note?.length === note.length, 'the file did not arrive whole');
    fs.writeFileSync(file, JSON.stringify({ name: `${PREFIX}-file-b` }));
    await call('documents', 'update', { type: 'Item', id, file });
    const after = await call('documents', 'get', { type: 'Item', id, fields: ['name'] });
    expect(after.data?.name === `${PREFIX}-file-b`, 'update from the file did not apply');
    try {
      await call('documents', 'create', { type: 'Item', file: path.join(dir, 'missing.json') });
    } catch (error) {
      expect(/Cannot read the data file/.test(error.message), `unexpected: ${error.message}`);
      return '300 KB';
    }
    throw new Error('a missing file was accepted');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
await step('documents.update deletes and replaces flags', async () => {
  if (!actorId) skip('no test actor');
  const since = Date.now();
  const target = { type: 'Actor', id: actorId };
  const flags = { a: 1, b: { x: 1 }, c: { x: 1 } };
  await call('documents', 'update', { ...target, data: { 'flags.world': flags } });
  await call('documents', 'update', {
    ...target,
    data: { 'flags.world.-=a': null, 'flags.world.==b': { y: 2 }, 'flags.world.c': { y: 2 } },
  });
  const g = await call('documents', 'get', { ...target, fields: ['flags.world'] });
  const got = JSON.stringify(g.data?.flags?.world);
  expect(got === JSON.stringify({ b: { y: 2 }, c: { x: 1, y: 2 } }), `flags are ${got}`);
  const log = await call('diagnostics', 'errors', { since, source: 'core' });
  const complaints = log.entries.filter(e => /forced (deletion|replacement)/.test(e.message));
  expect(complaints.length === 0, 'Foundry warned about the old syntax');
});
await step('diagnostics.errors', async () => {
  const r = await call('diagnostics', 'errors', { limit: 5 });
  expect(r.entries.length <= 5 && r.shown === r.entries.length, 'limit not applied');
  expect(
    r.entries.every(e => e.source && e.message && e.count > 0),
    'an entry misses source, message or count'
  );
  return `${r.total} entries from ${Object.keys(r.bySource).length} sources`;
});
await step('diagnostics.measure-start, -status, -stop', async () => {
  await call('diagnostics', 'measure-start', { label: PREFIX, maxMinutes: 2 });
  let stopped;
  try {
    if (actorId) {
      for (const value of [1, 2, 3]) {
        const data = { 'flags.world.measured': value };
        await call('documents', 'update', { type: 'Actor', id: actorId, data });
      }
    }
    const status = await call('diagnostics', 'measure-status', { top: 3 });
    expect(status.running === true && status.label === PREFIX, 'not running');
  } finally {
    stopped = await call('diagnostics', 'measure-stop', { top: 50 });
  }
  if (actorId) {
    const writes = stopped.writes.find(w => w.key === 'module:foundry-mcp-bridge update Actor');
    expect(writes?.count === 3, `3 updates were counted as ${writes?.count ?? 0}`);
    expect(stopped.totals.socketMessages >= 3, 'socket messages not counted');
  }
  const after = await call('diagnostics', 'measure-status');
  expect(after.running === false, 'still running after measure-stop');
  return `${stopped.totals.writes} writes, ${stopped.totals.hookCalls} hook calls`;
});
await step('ui.open, windows, click, close', async () => {
  if (!actorId) skip('no test actor');
  const opened = await call('ui', 'open', { uuid: `Actor.${actorId}`, waitMs: 800 });
  expect(opened.rendered && opened.window?.id, 'the sheet did not open');
  const window = opened.window.id;
  try {
    const { windows } = await call('ui', 'windows');
    const mine = windows.find(w => w.id === window);
    expect(mine?.document?.uuid === `Actor.${actorId}`, 'the sheet is not listed');
    const miss = await call('ui', 'click', { window, button: `${PREFIX}-none` });
    expect(miss.clicked === false && miss.buttons.length > 0, 'a missing button was not reported');
  } catch (error) {
    // Below full access the click is refused, which is what it should do.
    if (canDelete || !/access/i.test(error.message)) throw error;
  } finally {
    await call('ui', 'close', { window });
  }
  const { windows } = await call('ui', 'windows');
  expect(!windows.some(w => w.id === window), 'the sheet is still open');
  return `${opened.window.class}, ${opened.errors.length} errors while opening`;
});
await step('ui.click presses a button in a dialog', async () => {
  if (!canDelete) skip('needs full access');
  // Foundry's own "create a folder" style dialogs differ per version; a script opens a plain one.
  const code = `foundry.applications.api.DialogV2.wait({ window: { title: '${PREFIX}-dialog' },
    content: '<p>live check</p>', rejectClose: false,
    buttons: [{ action: 'yes', label: 'Yes', callback: () => { globalThis.mcpLiveCheck = 'yes'; } },
              { action: 'no', label: 'No', callback: () => { globalThis.mcpLiveCheck = 'no'; } }] });
    await new Promise(resolve => setTimeout(resolve, 500));`;
  try {
    await call('macros', 'run-script', { code });
  } catch (error) {
    skip(`scripts are not allowed: ${String(error.message).slice(0, 60)}`);
  }
  const { windows } = await call('ui', 'windows');
  const dialog = windows.find(w => w.title === `${PREFIX}-dialog`);
  expect(dialog?.kind === 'dialog', 'the dialog is not listed as one');
  const r = await call('ui', 'click', { window: dialog.id, button: 'yes' });
  expect(r.clicked && r.closed.includes(dialog.id), 'the dialog did not close');
  const answer = await call('macros', 'run-script', {
    code: 'const a = globalThis.mcpLiveCheck; delete globalThis.mcpLiveCheck; return a;',
  });
  expect(answer.result === 'yes', `the dialog answered ${answer.result}`);
});

// --- copies from compendiums into a throwaway folder -----------------------------------------------
// Each copy goes into one folder per document type; deleting the folders with their contents
// at the end removes everything again.
const importedTypes = [];
const imported = [];
for (const type of [
  'Item',
  'Actor',
  'JournalEntry',
  'RollTable',
  'Scene',
  'Macro',
  'Playlist',
  'Cards',
]) {
  await step(`documents.create from a compendium (${type})`, async () => {
    if (!canWrite) skip('read only');
    const found = await firstEntry(type);
    if (!found) skip(`no ${type} pack with entries in this world`);
    const r = await call('documents', 'create', {
      type,
      from: { packId: found.packId, itemId: found.itemId },
      folder: IMPORT_FOLDER,
    });
    importedTypes.push(type);
    const id = r?.created?.[0]?.id;
    expect(r?.success && id, 'nothing created');
    imported.push({ type, id });
    const { folders = [] } = await call('documents', 'list', { type: 'Folder', subtype: type });
    const folder = folders.find(f => f.path === IMPORT_FOLDER);
    const g = await call('documents', 'get', { type, id, fields: ['folder'] });
    expect(folder && g.data?.folder === folder.id, 'the copy is not in the folder asked for');
    return r.created[0].name;
  });
}
await step('documents.create refuses a source of another type', async () => {
  if (!canWrite) skip('read only');
  const found = await firstEntry('Item');
  if (!found) skip('no Item pack');
  try {
    await call('documents', 'create', {
      type: 'Actor',
      from: { packId: found.packId, itemId: found.itemId },
    });
  } catch (error) {
    expect(/Item/.test(error.message), `unexpected error: ${error.message}`);
    return 'refused as expected';
  }
  throw new Error('an Item was copied as an Actor');
});

// --- clean up -------------------------------------------------------------------------------
for (const { type, id } of created.reverse()) {
  try {
    if (!canDelete) throw new Error('no delete access');
    await call('documents', 'delete', { type, id });
  } catch (error) {
    leftovers.push(`${type} ${id}: ${String(error.message).slice(0, 80)}`);
  }
}
for (const type of fixturePackTypes) {
  try {
    if (!canDelete) throw new Error('no delete access');
    await deleteFixturePack(type);
  } catch (error) {
    leftovers.push(`compendium world.${packNameOf(type)}: ${String(error.message).slice(0, 80)}`);
  }
}
for (const type of importedTypes) {
  try {
    if (!canDelete) throw new Error('no delete access');
    await deleteFolder(type, IMPORT_FOLDER);
  } catch (error) {
    leftovers.push(
      `folder "${IMPORT_FOLDER}" of ${type} with its contents: ${String(error.message).slice(0, 80)}`
    );
  }
}
// Deleting a folder must have taken its contents along: look, rather than trust the answer.
for (const { type, id } of imported) {
  try {
    await call('documents', 'get', { type, id, fields: ['name'] });
    leftovers.push(`${type} ${id}: still there after its folder was deleted`);
  } catch {
    // gone, as it should be
  }
}
// the folders made by the folder step
for (const folder of [`${PREFIX}-folder`, `${PREFIX}-inner2`]) {
  try {
    if (!canDelete) throw new Error('no delete access');
    await deleteFolder('Actor', folder);
  } catch (error) {
    if (!canDelete) leftovers.push(`Actor folder "${folder}": no delete access`);
  }
}

// Initiative, dice, tables and the cards that modules post for a fight. Only new messages of this
// GM that a system or module made, or that carry the test name: what someone typed stays.
if (messagesBefore) {
  const code = `const before = new Set(${JSON.stringify(messagesBefore)});
    const mine = game.messages.filter(m => !before.has(m.id) && m.author === game.user &&
      !/MCP execute-script/.test(m.content) && (m.rolls.length || Object.keys(m.flags).length ||
      JSON.stringify(m.toObject()).includes('${PREFIX}')));
    await ChatMessage.deleteDocuments(mine.map(m => m.id)); return mine.length;`;
  const { result } = await call('macros', 'run-script', { code });
  console.log(`      ${result} chat cards of this run removed`);
} else if (canWrite) {
  leftovers.push('chat cards of this run (scripts are not allowed, so they stay)');
}

for (const folder of questFolders) {
  await deleteFolder('JournalEntry', folder).catch(error =>
    leftovers.push(`JournalEntry folder "${folder}": ${String(error.message).slice(0, 80)}`)
  );
}
if (withReload) {
  await step('world.reload (the bridge comes back by itself)', async () => {
    await call('world', 'reload');
    await new Promise(resolve => setTimeout(resolve, 5000));
    const until = Date.now() + 90_000;
    while (Date.now() < until) {
      const back = await call('world', 'info').catch(() => undefined);
      if (back?.id) return;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    throw new Error('the bridge did not come back within 90 s');
  });
}

// --- report ---------------------------------------------------------------------------------
// Cards that cannot be removed and the upload are announced; anything else is a failure.
const undeleted = canDelete
  ? leftovers.filter(l => !/^(chat cards|the uploaded)/.test(l)).length
  : 0;
const failed = results.filter(r => r.status === 'FAIL').length + undeleted;
console.log(
  `\n${results.filter(r => r.status === 'pass').length} passed, ${failed} failed, ` +
    `${results.filter(r => r.status === 'skip').length} skipped (${system}, ${caps.accessLevel.label})`
);
if (leftovers.length)
  console.log(`\nLeft in the world (delete by hand):\n- ${leftovers.join('\n- ')}`);
await client.close();
process.exit(failed ? 1 : 0);
