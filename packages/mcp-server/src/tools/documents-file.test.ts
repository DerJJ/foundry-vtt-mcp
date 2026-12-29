/**
 * documents create and update with `file`: the server reads the data from a JSON file on its own
 * machine, so a large document (an exported character) never has to pass through the client.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DocumentsTools, readDataFile } from './documents.js';

function makeTools() {
  const query = vi.fn(async () => ({ success: true }));
  const logger: any = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  logger.child = () => logger;
  return { tools: new DocumentsTools({ foundryClient: { query } as any, logger }), query };
}

let dir: string;
const file = (name: string) => path.join(dir, name);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'documents-file-test-'));
  await fs.writeFile(
    file('actor.json'),
    `\uFEFF${JSON.stringify({ name: 'Hero', type: 'character' })}`
  );
  await fs.writeFile(file('list.json'), JSON.stringify([{ name: 'A' }, { name: 'B' }]));
  await fs.writeFile(file('broken.json'), '{ not json');
  await fs.writeFile(file('number.json'), '42');
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('readDataFile', () => {
  it('reads an object or a list of objects, with or without a byte order mark', async () => {
    expect(await readDataFile(file('actor.json'))).toEqual({ name: 'Hero', type: 'character' });
    expect(await readDataFile(file('list.json'))).toEqual([{ name: 'A' }, { name: 'B' }]);
  });

  it('says what is wrong with a file', async () => {
    await expect(readDataFile(file('missing.json'))).rejects.toThrow('Cannot read the data file');
    await expect(readDataFile(dir)).rejects.toThrow('is not a file');
    await expect(readDataFile(file('broken.json'))).rejects.toThrow('is not valid JSON');
    await expect(readDataFile(file('number.json'))).rejects.toThrow(
      'an object or a list of objects'
    );
  });
});

describe('documents with file', () => {
  it('sends the data of the file to the bridge', async () => {
    const { tools, query } = makeTools();
    await tools.handleDocuments({
      action: 'create',
      type: 'Actor',
      file: file('actor.json'),
      folder: 'Party',
    });
    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.documents', {
      action: 'create',
      type: 'Actor',
      data: { name: 'Hero', type: 'character' },
      folderSegments: ['Party'],
    });
  });

  it('works for update, and refuses other actions or data and file together', async () => {
    const { tools, query } = makeTools();
    await tools.handleDocuments({
      action: 'update',
      type: 'Actor',
      name: 'Hero',
      file: file('actor.json'),
    });
    expect((query.mock.calls[0] as any[])[1].data).toEqual({ name: 'Hero', type: 'character' });
    await expect(
      tools.handleDocuments({ action: 'get', type: 'Actor', file: file('actor.json') })
    ).rejects.toThrow('create and update only');
    await expect(
      tools.handleDocuments({ action: 'create', type: 'Actor', data: {}, file: file('actor.json') })
    ).rejects.toThrow('not both');
    await expect(
      tools.handleDocuments({ action: 'update', type: 'Actor', name: 'Hero' })
    ).rejects.toThrow('update needs data or file');
  });
});
