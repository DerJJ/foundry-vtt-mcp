import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorLog } from './diagnostics.js';
import { InterfaceService, listButtons, matchButtons } from './interface.js';

/** A tiny stand-in for a DOM element with buttons. */
function button(label: string, attrs: Record<string, string> = {}, onClick = vi.fn()) {
  return {
    textContent: label,
    dataset: attrs['data-action'] ? { action: attrs['data-action'] } : {},
    getAttribute: (name: string) => attrs[name] ?? null,
    disabled: attrs['disabled'] === 'true',
    click: onClick,
  };
}
function root(buttons: any[], text = 'Window text') {
  return { querySelectorAll: () => buttons, innerText: text };
}

describe('buttons', () => {
  const buttons = listButtons(
    root([
      button('Approve', { 'data-action': 'approve' }),
      button('Decline', { 'data-action': 'decline' }),
      button('', { 'aria-label': 'Close Window', 'data-action': 'close' }),
      button('', {}),
    ])
  );

  it('lists label, action and name, and skips buttons without any', () => {
    expect(buttons.map(b => b.info)).toEqual([
      { label: 'Approve', action: 'approve' },
      { label: 'Decline', action: 'decline' },
      { label: 'Close Window', action: 'close' },
    ]);
  });

  it('matches exactly first, then by part of the label', () => {
    expect(matchButtons(buttons, 'approve').map(b => b.info.label)).toEqual(['Approve']);
    expect(matchButtons(buttons, 'close').map(b => b.info.label)).toEqual(['Close Window']);
    expect(matchButtons(buttons, 'cline').map(b => b.info.label)).toEqual(['Decline']);
    expect(matchButtons(buttons, 'missing')).toEqual([]);
  });
});

describe('InterfaceService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setup() {
    const messages: any[] = [];
    const approve = vi.fn(() => {
      dialog.rendered = false;
      messages.push({ id: 'm2', content: '<p>Approved</p>', speaker: { alias: 'GM' } });
    });
    const dialog: any = {
      id: 'dialog-1',
      rendered: true,
      hasFrame: true,
      title: 'Approve automation request',
      constructor: { name: 'DialogV2' },
      element: root([button('Approve', { 'data-action': 'approve' }, approve), button('Decline')]),
      close: vi.fn(async () => {
        dialog.rendered = false;
      }),
    };
    const sidebar: any = { id: 'sidebar', rendered: true, hasFrame: false, element: root([]) };
    const instances = new Map<string, any>([
      ['dialog-1', dialog],
      ['sidebar', sidebar],
    ]);
    vi.stubGlobal('foundry', { applications: { instances } });
    vi.stubGlobal('ui', { windows: {} });
    vi.stubGlobal('game', { messages: { contents: messages } });
    return { dialog, approve, instances, messages };
  }

  it('lists framed windows, or everything with all', async () => {
    setup();
    const service = new InterfaceService(new ErrorLog());
    const { windows } = await service.run({ action: 'windows' });
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({
      id: 'dialog-1',
      kind: 'dialog',
      title: 'Approve automation request',
    });
    expect(windows[0].buttons.map((b: any) => b.label)).toEqual(['Approve', 'Decline']);
    expect((await service.run({ action: 'windows', all: true })).windows).toHaveLength(2);
  });

  it('clicks a button and reports what changed', async () => {
    const { approve } = setup();
    const service = new InterfaceService(new ErrorLog());
    const result = await service.run({
      action: 'click',
      window: 'dialog-1',
      button: 'approve',
      waitMs: 0,
    });
    expect(approve).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ clicked: true, closed: ['dialog-1'] });
    expect(result.newMessages).toEqual([{ id: 'm2', speaker: 'GM', text: 'Approved' }]);
  });

  it('says which buttons exist when none matches, and refuses an unknown window', async () => {
    setup();
    const service = new InterfaceService(new ErrorLog());
    const result = await service.run({
      action: 'click',
      window: 'dialog-1',
      button: 'Maybe',
      waitMs: 0,
    });
    expect(result.clicked).toBe(false);
    expect(result.buttons.map((b: any) => b.label)).toEqual(['Approve', 'Decline']);
    await expect(service.run({ action: 'click', window: 'x', button: 'a' })).rejects.toThrow(
      'No open window'
    );
    await expect(service.run({ action: 'click', window: 'dialog-1' })).rejects.toThrow(
      'needs button'
    );
  });

  it('clicks a button in a chat card shown in the log', async () => {
    setup();
    const press = vi.fn();
    const card = root([button('Use', { 'data-action': 'use' }, press)]);
    vi.stubGlobal('document', { querySelectorAll: () => [card] });
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    const service = new InterfaceService(new ErrorLog());
    const result = await service.run({ action: 'click', message: 'm1', button: 'Use', waitMs: 0 });
    expect(press).toHaveBeenCalledTimes(1);
    expect(result.clicked).toBe(true);
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    await expect(service.run({ action: 'click', message: 'm9', button: 'Use' })).rejects.toThrow(
      'not shown'
    );
  });

  it("opens a document's sheet and closes a window", async () => {
    const { instances, dialog } = setup();
    const sheet: any = {
      id: 'sheet-1',
      rendered: false,
      hasFrame: true,
      title: 'Hero',
      constructor: { name: 'CharacterSheetPF2e' },
      element: root([button('Strike')], 'Hero Level 6'),
      render: vi.fn(async () => {
        sheet.rendered = true;
        instances.set('sheet-1', sheet);
      }),
    };
    const actor = { uuid: 'Actor.a1', name: 'Hero', documentName: 'Actor', sheet };
    sheet.document = actor;
    vi.stubGlobal('fromUuid', async (uuid: string) => (uuid === 'Actor.a1' ? actor : null));
    const service = new InterfaceService(new ErrorLog());
    const opened = await service.run({ action: 'open', uuid: 'Actor.a1', waitMs: 0 });
    expect(opened.rendered).toBe(true);
    expect(opened.window).toMatchObject({ id: 'sheet-1', kind: 'sheet', text: 'Hero Level 6' });
    expect(opened.window.document).toEqual({ uuid: 'Actor.a1', name: 'Hero', type: 'Actor' });
    await expect(service.run({ action: 'open', uuid: 'Actor.none' })).rejects.toThrow(
      'No document'
    );
    await expect(service.run({ action: 'open' })).rejects.toThrow('open needs uuid');

    expect(await service.run({ action: 'close', window: 'dialog-1' })).toEqual({
      closed: 'dialog-1',
      rendered: false,
    });
    expect(dialog.close).toHaveBeenCalled();
  });
});
