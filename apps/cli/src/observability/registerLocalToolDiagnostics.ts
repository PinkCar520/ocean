import { setLocalToolDiagnostics } from '@ocean/local-tools/host.js';
import {
  debugCaptureToken,
  recordDiagnosticEvent,
  recordGitOperation,
  recordShellSettlement,
} from './debugLog.js';

/**
 * Wire the CLI debug log into the shared local tool layer. Importing this
 * module registers the sink; hosts that never import it keep the package's
 * no-op diagnostics.
 */
setLocalToolDiagnostics({
  debugCaptureToken,
  recordShellSettlement,
  recordGitOperation,
  recordDiagnosticEvent,
});
