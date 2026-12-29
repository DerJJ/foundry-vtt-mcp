/**
 * The windows of this GM browser: list what is open, open a document's sheet, close a window,
 * and click a button in a window or in a chat card, the way the GM would. Every answer that
 * follows an action says what changed: windows that opened or closed, chat messages that were
 * posted, and errors that were logged meanwhile.
 */

import { errorLog, type ErrorLog } from './diagnostics.js';

export interface InterfaceRequest {
  action: 'windows' | 'open' | 'close' | 'click';
  /** close and click: the window's id, as windows lists it. */
  window?: string;
  /** open: the document's uuid, such as "Actor.abc123" or "Compendium.pf2e.spells.Item.xyz". */
  uuid?: string;
  /** open: instead of uuid, a world document by type and exact name. */
  documentType?: string;
  name?: string;
  /** click: a chat message id instead of a window. */
  message?: string;
  /** click: the button's label, its data-action or its name. */
  button?: string;
  /** click: which of several matching buttons (from 0). */
  index?: number;
  /** open and click: how long to wait for what follows (default 600 ms, at most 10000). */
  waitMs?: number;
  /** windows and open: how much text of a window to return (default 2000 characters). */
  maxChars?: number;
  /** windows: also the parts of the interface that are not separate windows (sidebar, hotbar...). */
  all?: boolean;
}

const BUTTONS =
  'button, a[data-action], [role="button"], a.button, input[type="button"], input[type="submit"]';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function clampWait(waitMs: number | undefined): number {
  return Math.min(10_000, Math.max(0, Math.floor(waitMs ?? 600)));
}

/** An application's root element, for both application frameworks of Foundry. */
function elementOf(app: any): any {
  const element = app?.element;
  if (!element) return null;
  return element.jquery ? (element[0] ?? null) : element;
}

function labelOf(element: any): string {
  const text = String(element?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return (
    text ||
    element?.getAttribute?.('aria-label') ||
    element?.getAttribute?.('data-tooltip') ||
    element?.getAttribute?.('title') ||
    element?.value ||
    ''
  );
}

export interface ButtonInfo {
  label: string;
  action?: string;
  name?: string;
  disabled?: boolean;
}

export function listButtons(root: any): { element: any; info: ButtonInfo }[] {
  const found: { element: any; info: ButtonInfo }[] = [];
  for (const element of Array.from<any>(root?.querySelectorAll?.(BUTTONS) ?? [])) {
    const info: ButtonInfo = { label: labelOf(element) };
    const action = element.dataset?.action ?? element.getAttribute?.('data-action');
    if (action) info.action = String(action);
    const name = element.getAttribute?.('name');
    if (name) info.name = String(name);
    if (element.disabled) info.disabled = true;
    if (!info.label && !info.action && !info.name) continue;
    found.push({ element, info });
  }
  return found;
}

/** The buttons that fit a query: exact label, action or name first, then a label that contains it. */
export function matchButtons<T extends { info: ButtonInfo }>(buttons: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  const exact = buttons.filter(({ info }) =>
    [info.label, info.action, info.name].some(value => value?.toLowerCase() === q)
  );
  return exact.length ? exact : buttons.filter(({ info }) => info.label.toLowerCase().includes(q));
}

function textOf(element: any, maxChars: number): string {
  const text = String(element?.innerText ?? element?.textContent ?? '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

export class InterfaceService {
  constructor(private readonly log: ErrorLog = errorLog) {}

  async run(request: InterfaceRequest): Promise<any> {
    switch (request?.action) {
      case 'windows':
        return this.windows(request);
      case 'open':
        return this.open(request);
      case 'close':
        return this.close(request);
      case 'click':
        return this.click(request);
      default:
        throw new Error(`Unknown ui action: ${String((request as any)?.action)}`);
    }
  }

  /** Every application: Foundry's current framework, and the older one some modules still use. */
  private apps(): { id: string; app: any }[] {
    const g = globalThis as any;
    const out: { id: string; app: any }[] = [];
    for (const [id, app] of g.foundry?.applications?.instances ?? [])
      out.push({ id: String(id), app });
    for (const app of Object.values<any>(g.ui?.windows ?? {})) {
      out.push({ id: String(app.id ?? app.appId), app });
    }
    return out;
  }

  private framed(app: any): boolean {
    if ('hasFrame' in (app ?? {})) return !!app.hasFrame;
    return app?.options?.popOut !== false;
  }

  private describe(id: string, app: any, maxChars = 0): Record<string, unknown> {
    const element = elementOf(app);
    const document = app?.document;
    const name = app?.constructor?.name ?? 'Application';
    const dialog =
      /Dialog/.test(name) || /Dialog/.test(Object.getPrototypeOf(app)?.constructor?.name ?? '');
    const row: Record<string, unknown> = {
      id,
      class: name,
      title: app?.title ?? app?.options?.window?.title ?? '',
      kind: dialog ? 'dialog' : document ? 'sheet' : 'window',
    };
    if (document?.uuid)
      row['document'] = { uuid: document.uuid, name: document.name, type: document.documentName };
    const buttons = listButtons(element).map(button => button.info);
    if (buttons.length) row['buttons'] = buttons.slice(0, 40);
    if (maxChars > 0) row['text'] = textOf(element, maxChars);
    return row;
  }

  private windows(request: InterfaceRequest): any {
    const maxChars = Math.max(0, request.maxChars ?? 0);
    const shown = this.apps().filter(
      ({ app }) => app?.rendered && (request.all || this.framed(app))
    );
    return {
      windows: shown.map(({ id, app }) => this.describe(id, app, maxChars)),
      note: 'This GM browser only. click takes a window id and a button label or action.',
    };
  }

  private find(id: string | undefined): any {
    if (!id) throw new Error('Name the window: its id, as windows lists it.');
    const found = this.apps().find(entry => entry.id === id);
    if (!found) throw new Error(`No open window with id ${id}. windows lists them.`);
    return found.app;
  }

  private async resolve(request: InterfaceRequest): Promise<any> {
    const g = globalThis as any;
    if (request.uuid) {
      const doc = await g.fromUuid?.(request.uuid);
      if (!doc) throw new Error(`No document with uuid ${request.uuid}.`);
      return doc;
    }
    if (request.documentType && request.name) {
      const collection = g.game?.collections?.get?.(request.documentType);
      if (!collection) throw new Error(`No world collection of type ${request.documentType}.`);
      const wanted = request.name.toLowerCase();
      const doc = collection.find?.((d: any) => String(d.name).toLowerCase() === wanted);
      if (!doc) throw new Error(`No ${request.documentType} named ${request.name}.`);
      return doc;
    }
    throw new Error('open needs uuid, or documentType and name.');
  }

  /** What changed while something happened: windows, chat messages, errors. */
  private snapshot(): { ids: Set<string>; messages: Set<string>; time: number } {
    const g = globalThis as any;
    return {
      ids: new Set(
        this.apps()
          .filter(({ app }) => app?.rendered)
          .map(({ id }) => id)
      ),
      messages: new Set((g.game?.messages?.contents ?? []).map((m: any) => String(m.id))),
      time: Date.now(),
    };
  }

  private changes(before: ReturnType<InterfaceService['snapshot']>): Record<string, unknown> {
    const g = globalThis as any;
    const now = this.apps().filter(({ app }) => app?.rendered);
    const ids = new Set(now.map(({ id }) => id));
    const opened = now.filter(({ id, app }) => !before.ids.has(id) && this.framed(app));
    const closed = [...before.ids].filter(id => !ids.has(id));
    const messages = (g.game?.messages?.contents ?? []).filter(
      (m: any) => !before.messages.has(String(m.id))
    );
    const errors = this.log.read({ since: before.time - 1, limit: 10 });
    return {
      opened: opened.map(({ id, app }) => this.describe(id, app, 600)),
      closed,
      newMessages: messages.slice(-10).map((m: any) => ({
        id: m.id,
        speaker: m.speaker?.alias ?? m.author?.name ?? null,
        text: textOf({ textContent: String(m.content ?? '').replace(/<[^>]+>/g, ' ') }, 300),
      })),
      errors: errors.total ? errors.entries : [],
    };
  }

  private async open(request: InterfaceRequest): Promise<any> {
    const doc = await this.resolve(request);
    const sheet = doc?.sheet;
    if (!sheet) throw new Error(`${doc?.documentName ?? 'This document'} has no sheet.`);
    const before = this.snapshot();
    const wait = clampWait(request.waitMs);
    await sheet.render({ force: true });
    const until = Date.now() + Math.max(wait, 200);
    while (!sheet.rendered && Date.now() < until) await sleep(50);
    await sleep(wait);
    const id = this.apps().find(({ app }) => app === sheet)?.id ?? String(sheet.id ?? '');
    return {
      rendered: !!sheet.rendered,
      window: this.describe(id, sheet, Math.max(0, request.maxChars ?? 2000)),
      tabs: Array.from(elementOf(sheet)?.querySelectorAll?.('nav [data-tab]') ?? []).map(
        (tab: any) => labelOf(tab) || tab.dataset?.tab
      ),
      ...this.changes(before),
    };
  }

  private async close(request: InterfaceRequest): Promise<any> {
    const app = this.find(request.window);
    await app.close();
    return { closed: request.window, rendered: !!app.rendered };
  }

  private async click(request: InterfaceRequest): Promise<any> {
    if (!request.button) throw new Error('click needs button: a label, an action or a name.');
    let root: any;
    let where: string;
    if (request.message) {
      const g = globalThis as any;
      const escape = g.CSS?.escape ?? ((value: string) => value.replace(/"/g, '\\"'));
      const candidates = Array.from(
        g.document?.querySelectorAll?.(`[data-message-id="${escape(request.message)}"]`) ?? []
      );
      root =
        candidates.find(
          candidate => matchButtons(listButtons(candidate), request.button!).length
        ) ?? candidates[0];
      if (!root) {
        throw new Error(
          `Chat message ${request.message} is not shown in this browser's chat log. Only rendered messages can be clicked.`
        );
      }
      where = `chat message ${request.message}`;
    } else {
      root = elementOf(this.find(request.window));
      where = `window ${request.window}`;
    }
    const buttons = listButtons(root);
    const matches = matchButtons(buttons, request.button);
    if (!matches.length) {
      return {
        clicked: false,
        error: `No button "${request.button}" in ${where}.`,
        buttons: buttons.map(button => button.info),
      };
    }
    const index = Math.max(0, Math.floor(request.index ?? 0));
    const target = matches[index];
    if (!target) {
      return {
        clicked: false,
        error: `Only ${matches.length} buttons match "${request.button}"; index ${index} is too high.`,
        matches: matches.map(button => button.info),
      };
    }
    if (target.info.disabled)
      return { clicked: false, error: 'That button is disabled.', button: target.info };
    const before = this.snapshot();
    target.element.click();
    await sleep(clampWait(request.waitMs));
    return {
      clicked: true,
      button: target.info,
      ...(matches.length > 1 ? { alsoMatched: matches.length - 1 } : {}),
      ...this.changes(before),
    };
  }
}
