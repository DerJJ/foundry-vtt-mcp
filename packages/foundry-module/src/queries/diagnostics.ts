import { DiagnosticsService, type DiagnosticsRequest } from '../services/diagnostics.js';
import { InterfaceService, type InterfaceRequest } from '../services/interface.js';
import { validateFoundryState } from '../services/support.js';
import { validateGMAccess } from './gm-access.js';
import type { QueryGroup, QueryHandler } from './query-registry.js';

/**
 * The `diagnostics` query (errors and warnings by module, measuring writes, messages and hook
 * time) and the `ui` query (windows of this GM browser: list, open, close, click).
 */
export class DiagnosticsQueries implements QueryGroup {
  constructor(
    private readonly diagnostics: DiagnosticsService = new DiagnosticsService(),
    private readonly ui: InterfaceService = new InterfaceService()
  ) {}

  routes(): Record<string, QueryHandler> {
    return {
      diagnostics: this.handleDiagnostics.bind(this),
      ui: this.handleInterface.bind(this),
    };
  }

  async handleDiagnostics(data: DiagnosticsRequest): Promise<any> {
    const gmCheck = validateGMAccess();
    if (!gmCheck.allowed) return { error: 'Access denied', success: false };
    try {
      return this.diagnostics.run(data);
    } catch (error) {
      throw new Error(
        `diagnostics ${data?.action ?? ''}: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async handleInterface(data: InterfaceRequest): Promise<any> {
    const gmCheck = validateGMAccess();
    if (!gmCheck.allowed) return { error: 'Access denied', success: false };
    validateFoundryState();
    try {
      return await this.ui.run(data);
    } catch (error) {
      throw new Error(
        `ui ${data?.action ?? ''}: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }
}
