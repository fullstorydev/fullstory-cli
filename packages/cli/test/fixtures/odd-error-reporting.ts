// Preloaded with --import: a command fails with exit 5, then reporting goes wrong. ODD picks how:
// its error JSON has the wrong shape, its toErrorJson throws, or its finally() throws after the
// line is out. `valid-json` is custom error JSON that must go out as is. The tests run the first
// two and `valid-json` through the built-in `version` and through BaseCommand's catch
// (`sessions list`), and the throwing finally() through `version` only. Unit tests in core cover
// more wrong shapes against writeErrorJson directly.
import { Command } from '@oclif/core';

// init, finally and toErrorJson are protected, so reach them through a looser type.
type Patchable = {
  init(this: Patchable & Command): Promise<void>;
  finally(): Promise<unknown>;
  toErrorJson(): unknown;
};
const prototype = Command.prototype as unknown as Patchable;

if (process.env.ODD === 'finally-throws') {
  prototype.finally = async () => {
    throw new Error('finally broke');
  };
}
prototype.init = async function () {
  const shapes: Record<string, unknown> = {
    'wrong-shape-json': { message: 'no error key' },
    'valid-json': {
      error: { code: 'retryable', message: 'custom', hint: 'custom hint' },
      extra: 1,
    },
  };
  const odd = process.env.ODD ?? '';
  if (odd in shapes) this.toErrorJson = () => shapes[odd];
  if (process.env.ODD === 'throwing-json') {
    this.toErrorJson = () => {
      throw new Error('toErrorJson broke');
    };
  }
  this.error('main failed', { exit: 5 });
};
