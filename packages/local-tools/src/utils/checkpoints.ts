import { homedir } from 'node:os';
import { Checkpoints as CoreCheckpoints, type ToolContext } from '@ocean/core/checkpoints';
export type { ToolContext } from '@ocean/core/checkpoints';

/** Native CLI history is private user data, not project source. */
export class Checkpoints extends CoreCheckpoints {
  constructor(context: ToolContext) {
    super(context, homedir());
  }
}
