// Preloaded with --import: a command fails with exit 5, then reporting goes wrong. ODD picks how:
// its error JSON can't be serialized or is missing, or its finally() throws after the line is out.
import { Command } from '@oclif/core';

if (process.env.ODD === 'finally-throws') {
  Command.prototype.finally = async () => {
    throw new Error('finally broke');
  };
}
Command.prototype.init = async function () {
  if (process.env.ODD === 'undefined-json') this.toErrorJson = () => undefined;
  if (process.env.ODD === 'circular-json') {
    this.toErrorJson = () => {
      const json = {};
      json.self = json;
      return json;
    };
  }
  this.error('main failed', { exit: 5 });
};
