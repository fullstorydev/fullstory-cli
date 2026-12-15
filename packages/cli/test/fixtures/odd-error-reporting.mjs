// Preloaded with --import: a command fails with exit 5, then reporting goes wrong. ODD picks how:
// its error JSON can't be serialized, is missing, has the wrong shape (also through toJSON), its
// toErrorJson throws, or its finally() throws after the line is out. `valid-json` and `tojson-json`
// are custom error JSON that must go out as is.
import { Command } from '@oclif/core';

if (process.env.ODD === 'finally-throws') {
  Command.prototype.finally = async () => {
    throw new Error('finally broke');
  };
}
Command.prototype.init = async function () {
  const shapes = {
    'undefined-json': undefined,
    'null-json': null,
    'string-json': 'boom',
    'array-json': [],
    'wrong-shape-json': { message: 'no error key' },
    'string-error-json': { error: 'boom' },
    'number-code-json': { error: { code: 5, message: 'x' } },
    'no-message-json': { error: { code: 'retryable' } },
    'number-message-json': { error: { code: 'retryable', message: 5 } },
    'tojson-bare': { error: { code: 'retryable', message: 'x' }, toJSON: () => 'bare' },
    'valid-json': {
      error: { code: 'retryable', message: 'custom', hint: 'custom hint' },
      extra: 1,
    },
    'tojson-json': {
      toJSON: () => ({
        error: { code: 'retryable', message: 'custom', hint: 'custom hint' },
        extra: 1,
      }),
    },
  };
  if (process.env.ODD in shapes) this.toErrorJson = () => shapes[process.env.ODD];
  if (process.env.ODD === 'throwing-json') {
    this.toErrorJson = () => {
      throw new Error('toErrorJson broke');
    };
  }
  if (process.env.ODD === 'circular-json') {
    this.toErrorJson = () => {
      const json = {};
      json.self = json;
      return json;
    };
  }
  this.error('main failed', { exit: 5 });
};
