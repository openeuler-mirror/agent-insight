import { createLogger } from '../../../../../../packages/core/foundation/common/logging/runtime';
import { loggingConfig } from '../../../../../../packages/core/foundation/common/logging/config';
import type { Logger } from '../../../../../../packages/core/foundation/common/logging/logger';

let logger: Logger | undefined;
export function webLogger(): Logger {
  return logger ??= createLogger(loggingConfig());
}
