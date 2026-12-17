import { Errors, handle, run, ux } from '@oclif/core';
import {
  errorJsonOf,
  errorLineWritten,
  writeErrorJson,
  writeOneErrorPerProcess,
} from '../base-command.ts';
import { errorJson, processOutputFormat } from '../output.ts';
import { installCommandPatches } from './command-patches.ts';
import { createLifecycle, type LifecycleDeps, type ProcessEnv } from './lifecycle.ts';
import { normalizeError } from './normalize-error.ts';

/**
 * The helpers `launchCLI` lets a test replace: those of `LifecycleDeps`, plus
 * `writeOneErrorPerProcess`. Pass a fake process through `LaunchOptions.env`.
 */
export interface LaunchDeps extends LifecycleDeps {
  /** Turns on the rule that the first error line stays the only one. */
  writeOneErrorPerProcess(): void;
}

export interface LaunchOptions {
  /** The bin script's `import.meta.url`: oclif finds the package root from it. */
  moduleURL: string;
  /** The command line without the node and script paths. Defaults to the process's. */
  argv?: string[];
  /** The process to work on. Defaults to the real one. */
  env?: ProcessEnv;
  /** oclif's `run`. */
  run?: (argv: string[], moduleURL: string) => Promise<unknown>;
  /** Replaces helpers in `LaunchDeps` other than `env`, such as the output format check. */
  deps?: Partial<Omit<LaunchDeps, 'env'>>;
}

/** A running oclif spinner holds back stdout and stderr. Stop it so the result or error gets out. */
function stopSpinner(): void {
  try {
    ux.action.stop('!');
  } catch {}
}

/**
 * Runs the CLI: wires the process handling, patches the built-in commands, runs the command and
 * reports whatever goes wrong the way the output rules say. Returns a function that undoes the
 * oclif patches, for tests. The bin script is just `await launchCLI({ moduleURL: import.meta.url })`.
 */
export async function launchCLI(options: LaunchOptions): Promise<() => void> {
  const argv = options.argv ?? process.argv.slice(2);
  // Prompts color through Node's styleText, which reads NO_COLOR but not --no-color. Set it before
  // oclif loads any command: a module that imports the prompt library styles some text right away.
  // styleText lets FORCE_COLOR win over NO_COLOR, so drop it when color is off.
  if (argv.includes('--no-color')) process.env.NO_COLOR = '1';
  if (process.env.NO_COLOR) delete process.env.FORCE_COLOR;
  const env = options.env ?? (process as unknown as ProcessEnv);
  const deps: LaunchDeps = {
    env,
    outputFormat: () => processOutputFormat(),
    writeOneErrorPerProcess,
    errorLineWritten,
    writeErrorJson,
    errorJsonOf,
    errorJson,
    stopSpinner,
    handle: error => handle(error),
    logError: error => console.error(error),
    ...options.deps,
  };
  const life = createLifecycle(deps);

  deps.writeOneErrorPerProcess();
  life.install();
  const uninstall = installCommandPatches({ ...deps, startedHandling: life.startedHandling });

  try {
    await (options.run ?? run)(argv, options.moduleURL);
    // oclif's flush() gives up after 10 s and throws; a slow reader can take longer.
    await life.outputDrained();
    // A failure set the exit code (in JSON mode its line is already out). Exit now, so an open handle
    // or a late rejection can't delay the exit or add a second error line.
    if (env.exitCode) life.exitAfterOutput(Number(env.exitCode));
  } catch (error) {
    normalizeError(error);
    // Errors outside a command (`help bogus`, a built-in's parse error) follow the output rules too.
    if (!(error instanceof Errors.ExitError) && deps.outputFormat() === 'json') {
      // oclif's catch may have set 1 already; the code decided above wins.
      env.exitCode = undefined;
      deps.writeErrorJson(error, deps.errorJsonOf(error));
      life.exitAfterOutput(Number(env.exitCode ?? 1));
    } else {
      await life.handleAfterOutput(error instanceof Error ? error : new Error(String(error)));
    }
  }
  return uninstall;
}
