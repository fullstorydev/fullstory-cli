import * as prompts from '@clack/prompts';
import { ExitCode, FullstoryError } from '@fullstory/cli-core';
import clipboard from 'clipboardy';
import colors from 'picocolors';
import { chooseAgent, detectAgents, MANUAL_CHOICE } from './agents/index.ts';
import type { LaunchResult } from './agents/types.ts';
import { type FirstSessionStatus, showDemoGuide } from './demo.ts';
import { offerFollowUpPrompt } from './follow-up.ts';
import { type IntegrationSelection, selectIntegrations } from './integrations.ts';
import { readableNoteBody, showLogo } from './logo.ts';
import type { OpenAgentTarget } from './open-agent.ts';
import { CancelledError, type SetupAccount, type SetupOptions } from './options.ts';
import { guidePluginSetup, subtextServerFor } from './plugin.ts';
import { offerPluginSetup } from './plugin-setup.ts';
import {
  buildEnrichPrompt,
  buildSnippetPrompt,
  type PromptMode,
  type PromptTelemetry,
} from './prompt/build.ts';
import { offerPromptReview } from './prompt-review.ts';
import type { Telemetry } from './telemetry.ts';

/** What setup did. This is the `--json` result. */
export interface SetupResult {
  dir: string;
  org: string;
  /** Agent ID that ran or received the install, or `manual`. */
  agent: string;
  /**
   * `installed`: a terminal agent ran the install and confirmed it.
   * `partial`: a terminal agent exited 0 without confirming the install.
   * `handed_off`: a GUI agent was opened with the prompt; the person finishes there.
   * `prompt_copied`: the prompt was copied for an agent of the person's choice.
   */
  outcome: 'installed' | 'partial' | 'handed_off' | 'prompt_copied';
  first_session: FirstSessionStatus;
  /** The optional second step: identify users, link analytics, mask sensitive data. */
  enrichment: 'ran' | 'failed' | 'offered' | 'declined';
}

/** The logo and intro line, for a person at a terminal. Runs before login. */
export async function showIntro(options: SetupOptions): Promise<void> {
  await showLogo();
  prompts.intro(
    `${colors.bgCyan(colors.black(' Subtext '))} setup ${colors.dim(`v${options.version}`)}`,
  );
  prompts.log.message(
    `Setting up session capture in ${colors.cyan(options.dir)} using your own coding agent.`,
  );
  if (options.mock) prompts.log.warn('Mock mode: no real network calls will be made.');
}

/**
 * Installs the capture snippet with the person's own coding agent, then offers the optional
 * enrichment step. Runs after login, with the org already known.
 */
export async function runSetup(
  options: SetupOptions,
  account: SetupAccount,
  snippet: string,
  telemetry: Telemetry,
): Promise<SetupResult> {
  // Set once an agent is chosen, so a later cancel or failure carries the same harness.
  let selectedHarness: string | undefined;
  // Set once the funnel's last event is sent, so a failure after it isn't reported twice.
  let funnelClosed = false;
  const onEvent = (event: string, properties?: Record<string, unknown>) =>
    telemetry.note(event, properties);
  const server = subtextServerFor(account);

  try {
    // The fast path to a first captured session only installs the snippet, so the analytics
    // stack is asked for later, in the enrichment step.

    // Find the person's coding agents and pick one. Setup never brings its own agent.
    const spinner = prompts.spinner();
    spinner.start('Detecting coding agents on this machine…');
    const detected = await detectAgents();
    spinner.stop(
      detected.length > 0
        ? `Detected: ${detected.map(found => found.definition.name).join(', ')}`
        : 'No coding agents detected.',
    );
    telemetry.note('agents_detected', { agents: detected.map(found => found.definition.id) });

    const chosen = await chooseAgent(detected, options);
    const isTerminalRun = chosen !== MANUAL_CHOICE && chosen.definition.kind === 'terminal';
    const isAppRun = chosen !== MANUAL_CHOICE && chosen.definition.kind === 'app';
    selectedHarness = chosen === MANUAL_CHOICE ? MANUAL_CHOICE : chosen.definition.id;

    // GUI apps set up the Subtext plugin before the prompt is built, because whether it's
    // there decides who sends telemetry.
    let pluginReady = false;
    if (isAppRun) {
      pluginReady = await guidePluginSetup(chosen, server, options.yes);
      telemetry.note('plugin_setup', { agent: chosen.definition.id, ready: pluginReady });
    }

    // --print-prompt prints each install prompt right before it's used. The printed prompt is
    // exactly the one that runs.
    const printPromptForTesting = (label: string, prompt: string) => {
      if (options.printPrompt) process.stdout.write(`\n===== ${label} =====\n\n${prompt}\n\n`);
    };

    // The agent never gets a credential, so an install subprocess has nothing to steal:
    // - terminal runs ('stdout') print step markers that setup parses and sends itself;
    // - GUI handoffs ('mcp') log through the Subtext plugin's MCP tool, only when it's set up.
    // Setup always owns the start and complete events.
    const promptTelemetry: PromptTelemetry =
      !options.telemetry || options.mock
        ? 'none'
        : isTerminalRun
          ? 'stdout'
          : isAppRun && pluginReady
            ? 'mcp'
            : 'none';
    const promptMode: PromptMode = isTerminalRun ? 'headless' : 'interactive';

    const snippetPrompt = buildSnippetPrompt({
      snippet,
      mode: promptMode,
      telemetry: promptTelemetry,
    });
    printPromptForTesting('STEP 1: capture snippet install prompt', snippetPrompt);

    // Named in the gate below, so proceeding there is consent to what the run auto-approves.
    const autonomy =
      chosen !== MANUAL_CHOICE
        ? (chosen.definition.autonomy ?? 'auto-accepting file edits')
        : 'auto-accepting file edits';

    prompts.log.step(`${colors.bold('Step 1 of 2')} · Install the capture snippet`);

    // One gate for transparency and consent: the person can read the exact prompt, and
    // proceeding authorizes the run. --yes skips it.
    if (!options.yes) {
      const proceedLabel =
        chosen === MANUAL_CHOICE
          ? 'Continue'
          : isTerminalRun
            ? `Run the install now with ${chosen.definition.name}`
            : `Open ${chosen.definition.name} with the install prompt`;
      const proceedHint =
        chosen !== MANUAL_CHOICE && isTerminalRun
          ? `runs autonomously in ${options.dir}, ${autonomy}`
          : undefined;
      const { reviewed } = await offerPromptReview(snippetPrompt, {
        proceedLabel,
        proceedHint,
        openInBrowser: options.openInBrowser,
      });
      if (reviewed) telemetry.note('prompt_reviewed');
    }

    // Review tools for terminal runs are set up after the install, but consent is asked now
    // so the first-session guide isn't interrupted later.
    let reviewToolsConsent: boolean | undefined;
    if (isTerminalRun && !options.yes) {
      const answer = await prompts.confirm({
        message: `After the install, add Subtext review tools to ${chosen.definition.name} so it can replay your captured sessions?`,
      });
      // Nothing is installed yet, so Ctrl+C stops the whole run. Only "No" declines.
      if (prompts.isCancel(answer)) throw new CancelledError();
      reviewToolsConsent = answer;
    }

    // The single funnel start, sent by whoever owns telemetry for the branch below.
    const sendStart = (harness: string) => telemetry.step('start', undefined, { harness });

    // A Ctrl+C on the optional picker must not fail a run whose snippet is already in.
    const followUpSelection = async (): Promise<IntegrationSelection> => {
      try {
        return await selectIntegrations(options);
      } catch (error) {
        if (error instanceof CancelledError) return { integrations: [], other: [] };
        throw error;
      }
    };

    // Lays out the enrichment steps and asks whether to continue. Never throws: a "no" here
    // must not fail a run whose snippet is in.
    const confirmContinueEnriching = async (detail: string): Promise<boolean> => {
      if (options.yes) return true;
      const ready = await prompts.confirm({
        message: 'Continue to the optional enrichment step?',
        initialValue: true,
      });
      if (prompts.isCancel(ready) || !ready) return false;
      prompts.note(
        readableNoteBody(
          [
            'To get the most out of your captured sessions, three more steps:',
            '',
            '  1. Identify users: tie each session to the signed-in person.',
            '  2. Link analytics: add the session URL to the tools you already use.',
            '  3. Mask sensitive data: tag PII so it stays out of capture.',
            '',
            detail,
          ].join('\n'),
        ),
        `${colors.bold('Step 2 of 2')} · Enrich your Subtext setup (optional)`,
      );
      return true;
    };

    const dryRun = options.mock || options.printPrompt;

    // Manual handoff: copy the prompt, then offer step 2 as a copyable follow-up.
    if (chosen === MANUAL_CHOICE) {
      sendStart(MANUAL_CHOICE);
      let copied = true;
      try {
        await clipboard.write(snippetPrompt);
      } catch {
        copied = false;
      }
      telemetry.note('manual_handoff', { clipboard: copied });
      if (copied) {
        prompts.log.success('The install prompt is on your clipboard.');
        prompts.note(
          'Paste it into any coding agent opened at this project folder.\nThe agent will walk you through the snippet install step by step.',
          'Next step',
        );
      } else {
        prompts.log.warn('Could not write to the clipboard. Copy the prompt below.');
        process.stdout.write(`\n${snippetPrompt}\n\n`);
      }
      // The harness is unknown, so every path is shown.
      await offerPluginSetup(MANUAL_CHOICE, server, options, onEvent);
      const firstSession = await showDemoGuide({
        account,
        installPending: true,
        yes: options.yes,
        dryRun,
        onEvent,
      });
      let enrichment: SetupResult['enrichment'] = 'declined';
      if (
        await confirmContinueEnriching(
          "I'll prepare a follow-up prompt you can paste into your agent when you're ready.",
        )
      ) {
        const enrichPrompt = buildEnrichPrompt({
          selection: await followUpSelection(),
          mode: 'interactive',
          telemetry: 'none',
        });
        printPromptForTesting('STEP 2: enrichment prompt', enrichPrompt);
        await offerFollowUpPrompt({
          prompt: enrichPrompt,
          agentName: 'your coding agent',
          clipboardBusy: copied,
          yes: options.yes,
          onEvent,
        });
        enrichment = 'offered';
      }
      prompts.outro('Run setup again any time with: npx @fullstory/cli setup');
      await telemetry.flush();
      return result('prompt_copied', firstSession, enrichment);
    }

    // GUI app handoff: open the app once, then offer step 2 as a copyable follow-up. Without
    // the plugin the agent logs nothing, so setup sends the start itself.
    if (isAppRun) {
      const openTarget: OpenAgentTarget = {
        kind: 'app',
        name: chosen.definition.name,
        binaryPath: chosen.binaryPath,
        macAppName: chosen.macAppName,
        opensFolder: chosen.opensFolder,
        dir: options.dir,
      };
      if (!pluginReady) sendStart(chosen.definition.id);
      // --print-prompt already printed the prompt, so don't open the app.
      const launch: LaunchResult = options.printPrompt
        ? { mode: 'handoff', exitCode: 0, clipboardHoldsPrompt: false }
        : await chosen.definition.launch({
            prompt: snippetPrompt,
            cwd: options.dir,
            binaryPath: chosen.binaryPath,
            debug: options.debug,
            onEvent,
          });
      telemetry.note('wizard_completed', {
        agent: chosen.definition.id,
        mode: launch.mode,
        exit_code: launch.exitCode ?? null,
      });
      if (launch.followUp?.length) prompts.note(launch.followUp.join('\n'), 'Next steps');
      const firstSession = await showDemoGuide({
        account,
        installPending: true,
        yes: options.yes,
        dryRun,
        onEvent,
      });
      let enrichment: SetupResult['enrichment'] = 'declined';
      if (
        await confirmContinueEnriching(
          "I'll prepare a follow-up prompt you can paste into your agent when you're ready.",
        )
      ) {
        const enrichPrompt = buildEnrichPrompt({
          selection: await followUpSelection(),
          mode: 'interactive',
          telemetry: 'none',
        });
        printPromptForTesting('STEP 2: enrichment prompt', enrichPrompt);
        await offerFollowUpPrompt({
          prompt: enrichPrompt,
          agentName: chosen.definition.name,
          clipboardBusy: launch.clipboardHoldsPrompt,
          yes: options.yes,
          openTarget: options.printPrompt ? undefined : openTarget,
          onEvent,
        });
        enrichment = 'offered';
      }
      prompts.outro('Finish the install in your agent. It will guide you from here.');
      await telemetry.flush();
      return result('handed_off', firstSession, enrichment);
    }

    // Terminal run: drive the snippet install, then a second run for enrichment.
    sendStart(chosen.definition.id);

    // Marker lines come from an untrusted stream (the agent echoes output of repo code), so
    // each step is sent once, first marker wins. A fresh set per launch keeps step 1 from
    // hiding step 2 markers that share a name.
    const driveLaunch = async (
      launchPrompt: string,
    ): Promise<{ launch: LaunchResult; installSucceeded: boolean }> => {
      if (options.printPrompt) {
        prompts.log.info(colors.dim('--print-prompt: skipping the agent run.'));
        return { launch: { mode: 'ran', exitCode: 0 }, installSucceeded: true };
      }
      const sentMarkerSteps = new Set<string>();
      let installSucceeded = false;
      const launch = await chosen.definition.launch({
        prompt: launchPrompt,
        cwd: options.dir,
        binaryPath: chosen.binaryPath,
        debug: options.debug,
        onEvent,
        // `harness` goes last so a marker can never change attribution.
        onTelemetry: ({ step, outcome, metadata }) => {
          if (sentMarkerSteps.has(step)) return;
          sentMarkerSteps.add(step);
          if (step === 'install' && outcome === 'success') installSucceeded = true;
          telemetry.step(step, outcome, { ...metadata, harness: chosen.definition.id });
        },
      });
      return { launch, installSucceeded };
    };

    const { launch, installSucceeded } = await driveLaunch(snippetPrompt);
    telemetry.note('wizard_completed', {
      agent: chosen.definition.id,
      mode: launch.mode,
      exit_code: launch.exitCode ?? null,
    });

    // Exit 0 only proves the agent CLI finished. Codex and Gemini exit 0 even when the model
    // gave up, so success also needs the agent's own install marker. Without marker
    // instructions in the prompt, the exit code is all there is.
    const installConfirmed = installSucceeded || promptTelemetry !== 'stdout';

    if (launch.exitCode !== 0) {
      telemetry.step('complete', 'fail', { harness: chosen.definition.id });
      funnelClosed = true;
      prompts.outro(colors.yellow('The agent did not finish the install.'));
      await telemetry.flush();
      throw new FullstoryError(`The agent exited with code ${launch.exitCode ?? 'unknown'}.`, {
        exitCode: ExitCode.Unexpected,
        hint: 'Review its output above, then run fullstory setup again.',
      });
    }

    // Wire Subtext into the harness that ran the install, with the consent asked earlier.
    // Skipped under --print-prompt, which must not launch the agent CLI.
    if (!options.printPrompt) {
      await offerPluginSetup(chosen, server, options, onEvent, reviewToolsConsent);
    }
    const firstSession = await showDemoGuide({
      account,
      installPending: !installConfirmed,
      yes: options.yes,
      dryRun,
      onEvent,
    });

    // Step 2, after the person has seen capture work. A decline or Ctrl+C here is not a
    // failure: the snippet is already in.
    let enrichment: SetupResult['enrichment'] = 'declined';
    try {
      if (
        await confirmContinueEnriching(
          `This runs as another autonomous pass with ${chosen.definition.name} in ${options.dir}, ${autonomy}.`,
        )
      ) {
        const selection = await followUpSelection();
        const enrichPrompt = buildEnrichPrompt({
          selection,
          mode: 'headless',
          telemetry: promptTelemetry,
        });
        printPromptForTesting('STEP 2: enrichment prompt', enrichPrompt);
        const { launch: enrichLaunch } = await driveLaunch(enrichPrompt);
        telemetry.note('phase2_completed', { exit_code: enrichLaunch.exitCode ?? null });
        enrichment = enrichLaunch.exitCode === 0 ? 'ran' : 'failed';
        if (enrichLaunch.exitCode !== 0) {
          telemetry.note('phase2_failed', { exit_code: enrichLaunch.exitCode ?? null });
        }
      }
    } catch (error) {
      // Enrichment is optional: note the error and still report the install as it stands.
      if (!(error instanceof CancelledError)) {
        enrichment = 'failed';
        telemetry.note('phase2_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    telemetry.step('complete', installConfirmed ? 'success' : 'partial', {
      harness: chosen.definition.id,
    });
    prompts.outro(
      'Subtext install finished. Review the changes (and any subtext-*-report.md files), then deploy to capture real user sessions.',
    );
    await telemetry.flush();
    return result(installConfirmed ? 'installed' : 'partial', firstSession, enrichment);
  } catch (error) {
    if (funnelClosed) throw error;
    const harness = selectedHarness ? { harness: selectedHarness } : {};
    if (error instanceof CancelledError) {
      telemetry.finish('skipped', harness);
      prompts.cancel('Setup canceled. Nothing was changed.');
      await telemetry.flush();
      throw new FullstoryError('Setup canceled.', { exitCode: ExitCode.Interrupted });
    }
    // The endpoint has no field for the message, so only the outcome goes up.
    telemetry.finish('fail', harness);
    telemetry.note('wizard_error', {
      error: error instanceof Error ? error.message : String(error),
    });
    await telemetry.flush();
    throw error;
  }

  function result(
    outcome: SetupResult['outcome'],
    firstSession: FirstSessionStatus,
    enrichment: SetupResult['enrichment'],
  ): SetupResult {
    return {
      dir: options.dir,
      org: account.orgId,
      agent: selectedHarness ?? MANUAL_CHOICE,
      outcome,
      first_session: firstSession,
      enrichment,
    };
  }
}
