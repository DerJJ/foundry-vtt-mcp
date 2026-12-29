import { z } from 'zod';
import { FoundryClient } from '../foundry-client.js';
import { Logger } from '../logger.js';

export interface DiagnosticsToolsOptions {
  foundryClient: FoundryClient;
  logger: Logger;
}

const diagnosticsSchema = z.object({
  action: z.enum(['errors', 'measure-start', 'measure-status', 'measure-stop']),
  since: z.union([z.string(), z.number()]).optional(),
  source: z.string().min(1).optional(),
  level: z.enum(['error', 'warn']).optional(),
  limit: z.number().int().positive().optional(),
  clear: z.boolean().optional(),
  label: z.string().optional(),
  maxMinutes: z.number().positive().optional(),
  top: z.number().int().positive().optional(),
});

const uiSchema = z.object({
  action: z.enum(['windows', 'open', 'close', 'click']),
  window: z.string().min(1).optional(),
  uuid: z.string().min(1).optional(),
  documentType: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  message: z.string().min(1).optional(),
  button: z.string().min(1).optional(),
  index: z.number().int().min(0).optional(),
  waitMs: z.number().int().min(0).optional(),
  maxChars: z.number().int().min(0).optional(),
  all: z.boolean().optional(),
});

/**
 * What happens in the GM browser (errors by module, measuring writes, messages and hook time)
 * and its windows (list, open a sheet, close, click a button in a window or a chat card).
 */
export class DiagnosticsTools {
  private foundryClient: FoundryClient;
  private logger: Logger;

  constructor({ foundryClient, logger }: DiagnosticsToolsOptions) {
    this.foundryClient = foundryClient;
    this.logger = logger.child({ component: 'DiagnosticsTools' });
  }

  getToolDefinitions() {
    return [
      {
        name: 'diagnostics',
        description:
          'What happens in the GM browser, by module. errors lists the errors and warnings logged there, with the ' +
          'module, system or core code they came from. measure-start, measure-status and measure-stop count what ' +
          'the browser does in between: database writes, socket messages and their size, hook calls with the time ' +
          "each module's listeners take, redraws and long tasks.",
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['errors', 'measure-start', 'measure-status', 'measure-stop'],
            },
            since: {
              description:
                'errors: only entries after this time, an ISO string or milliseconds since 1970.',
              oneOf: [{ type: 'string' }, { type: 'number' }],
            },
            source: {
              type: 'string',
              description:
                'errors: only this source, such as "module:some-auras", "system:pf2e" or "core".',
            },
            level: {
              type: 'string',
              enum: ['error', 'warn'],
              description: 'errors: only this level.',
            },
            limit: {
              type: 'integer',
              description: 'errors: entries to return, newest first (default 50).',
            },
            clear: { type: 'boolean', description: 'errors: empty the log after reading it.' },
            label: { type: 'string', description: 'measure-start: a name for the measurement.' },
            maxMinutes: {
              type: 'number',
              description:
                'measure-start: stop by itself after this long (default 15, at most 60).',
            },
            top: {
              type: 'integer',
              description: 'measure-status and measure-stop: rows per table (default 25).',
            },
          },
          required: ['action'],
        },
      },
      {
        name: 'ui',
        description:
          'The windows of the GM browser. windows lists the open ones with their buttons; open shows the sheet of a ' +
          'document and reports its text and any errors; close closes a window; click presses a button in a window ' +
          'or in a chat card, as the GM would, and reports the windows that opened or closed, new chat messages and errors.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['windows', 'open', 'close', 'click'] },
            window: {
              type: 'string',
              description: 'close and click: the window id, as windows lists it.',
            },
            uuid: {
              type: 'string',
              description: 'open: the document uuid, such as "Actor.abc123" or a compendium uuid.',
            },
            documentType: {
              type: 'string',
              description:
                'open: instead of uuid, a world document type such as "Actor", with name.',
            },
            name: { type: 'string', description: 'open: the exact name, with documentType.' },
            message: {
              type: 'string',
              description: 'click: a chat message id, to press a button in that chat card.',
            },
            button: {
              type: 'string',
              description: 'click: the button label, its data-action or its name.',
            },
            index: {
              type: 'integer',
              description: 'click: which of several matching buttons, from 0.',
            },
            waitMs: {
              type: 'integer',
              description:
                'open and click: how long to wait for what follows (default 600, at most 10000).',
            },
            maxChars: {
              type: 'integer',
              description: 'windows and open: text of each window to return (open default 2000).',
            },
            all: {
              type: 'boolean',
              description:
                'windows: also parts of the interface that are not windows (sidebar, hotbar).',
            },
          },
          required: ['action'],
        },
      },
    ];
  }

  async handleDiagnostics(args: unknown): Promise<any> {
    const request = diagnosticsSchema.parse(args);
    this.logger.info('diagnostics', { action: request.action });
    return this.foundryClient.query('foundry-mcp-bridge.diagnostics', request);
  }

  async handleInterface(args: unknown): Promise<any> {
    const request = uiSchema.parse(args);
    this.logger.info('ui', { action: request.action, window: request.window });
    // A click or an open waits in the browser (up to 10 s) before it answers.
    const timeoutMs = Math.min(10_000, request.waitMs ?? 600) + 15_000;
    return this.foundryClient.query('foundry-mcp-bridge.ui', request, { timeoutMs });
  }
}
