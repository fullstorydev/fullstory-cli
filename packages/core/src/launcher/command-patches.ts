import { Command, Errors } from '@oclif/core';
import { BaseCommand } from '../base-command.ts';
import type { LifecycleDeps } from './lifecycle.ts';
import { validExitCode } from './normalize-error.ts';

/** What the patches read and call on a command, most of which oclif keeps protected. */
interface PatchedCommand {
  ctor: { enableJsonFlag?: boolean };
  parsed: boolean;
  toErrorJson(error: unknown): unknown;
  jsonEnabled(): boolean;
}

interface Patchable {
  toErrorJson: (error: unknown) => unknown;
  jsonEnabled: (this: PatchedCommand) => boolean;
  catch: (this: PatchedCommand, error: Error) => Promise<unknown>;
}

export interface CommandPatchDeps
  extends Pick<LifecycleDeps, 'outputFormat' | 'writeErrorJson' | 'errorJsonOf'> {
  /** The lifecycle's `startedHandling`: from here on a crash must not print over this error. */
  startedHandling(error: unknown): void;
}

/**
 * Built-in commands (`version`, `help`) don't extend `BaseCommand`. These patches give them the same
 * error JSON, the same text-or-JSON choice and the same stderr rule. Returns a function that puts
 * oclif's own methods back, for tests.
 */
export function installCommandPatches(deps: CommandPatchDeps): () => void {
  const proto = Command.prototype as unknown as Patchable;
  const original = {
    toErrorJson: proto.toErrorJson,
    jsonEnabled: proto.jsonEnabled,
    catch: proto.catch,
  };

  // `version --json` errors get the same shape this way, instead of oclif's dump of argv and config.
  proto.toErrorJson = deps.errorJsonOf;

  // They pick text or JSON the same way too: `version | cat` prints JSON.
  proto.jsonEnabled = function (this: PatchedCommand): boolean {
    // BaseCommand decides for itself and calls this for the bare --json flag.
    if (this instanceof BaseCommand || !this.ctor.enableJsonFlag) {
      return original.jsonEnabled.call(this);
    }
    return original.jsonEnabled.call(this) || deps.outputFormat() === 'json';
  };

  // Their JSON errors go to stderr too, so stdout only ever holds a result.
  proto.catch = async function (this: PatchedCommand, error: Error): Promise<unknown> {
    // oclif's text path uses the code as is, and 1.5 or 'x' would throw over the real message.
    if (error instanceof Errors.CLIError) error.oclif.exit = validExitCode(error);
    if (!this.jsonEnabled()) {
      deps.startedHandling(error);
      return original.catch.call(this, error);
    }
    // Handled here, so oclif must not warn that the command never parsed its arguments.
    this.parsed = true;
    // A throwing `toErrorJson` gives nothing, so the error is reported as itself.
    let json: unknown;
    try {
      json = this.toErrorJson(error);
    } catch {}
    if (!deps.writeErrorJson(error, json)) throw error;
    return undefined;
  };

  return () => {
    proto.toErrorJson = original.toErrorJson;
    proto.jsonEnabled = original.jsonEnabled;
    proto.catch = original.catch;
  };
}
