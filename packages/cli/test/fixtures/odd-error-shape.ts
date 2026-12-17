// Preloaded with --import: a command error with fields oclif's text printer can't read.
// ODD_SHAPE picks the field, ODD_WHERE whether it's thrown by the command or from a callback.
import { Command, Errors } from '@oclif/core';

function oddError() {
  const error = new Errors.CLIError('Odd failure.', { exit: 5 });
  // A string where oclif expects a list, on purpose.
  if (process.env.ODD_SHAPE === 'suggestions') {
    (error as { suggestions: unknown }).suggestions = 'Retry later.';
  }
  if (process.env.ODD_SHAPE === 'primitive-cause') error.cause = 'network down';
  if (process.env.ODD_SHAPE === 'cyclic-cause') {
    const other = new Error('Other failure.');
    error.cause = other;
    other.cause = error;
  }
  return error;
}

if (process.env.ODD_WHERE === 'callback') {
  setTimeout(() => {
    throw oddError();
  }, 50);
  setTimeout(() => {}, 5_000);
} else {
  // init is protected, so reach it through a looser type.
  const prototype = Command.prototype as unknown as { init(): Promise<void> };
  prototype.init = async () => {
    throw oddError();
  };
}
