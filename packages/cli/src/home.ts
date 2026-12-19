import { printable } from '@fullstory/cli-core';

export interface HomeState {
  bin: string;
  version: string;
  /** Set when FULLSTORY_API_KEY holds more than spaces. */
  usingApiKey: boolean;
  login: { email: string | undefined; orgs: readonly string[] } | undefined;
  defaultOrg: string | undefined;
  /** What to fix before `login` can work, like a folder where the login file goes. */
  loginProblem: string | undefined;
}

/** The page a person sees when they run the CLI with no command. Never starts anything. */
export function renderHome(state: HomeState): string {
  const { bin } = state;
  const lines = [''];

  if (state.loginProblem && !state.usingApiKey) {
    lines.push(
      `  Fullstory CLI ${state.version}`,
      '',
      `  ${state.loginProblem}`,
      '',
      `  See every command: ${bin} --help`,
      '',
    );
    return page(lines);
  }

  if (!state.login && !state.usingApiKey) {
    lines.push(
      `  Fullstory CLI ${state.version}`,
      '',
      '  Get started',
      `    ${bin} login     Log in to an existing account`,
      '',
      `  See every command: ${bin} --help`,
      '',
    );
    return page(lines);
  }

  const who = state.usingApiKey ? 'API key from FULLSTORY_API_KEY' : state.login?.email;
  const orgCount =
    state.login && state.login.orgs.length > 1 ? ` (${state.login.orgs.length} orgs)` : '';
  const org = state.defaultOrg ? `org ${state.defaultOrg}${orgCount}` : undefined;
  lines.push(
    `  ${[`Fullstory CLI ${state.version}`, who, org].filter(Boolean).join(' · ')}`,
    '',
    '  Commands',
    '    analytics         Metrics and segments',
    '    sessions          Find, read and review sessions',
    '    users             Look up users',
    '    login, logout     Log in or out',
    "    auth status       Who you're logged in as, and which org commands use",
    '',
    `  Details for a command: ${bin} <command> --help`,
    '',
  );
  return page(lines);
}

// The email, org and file paths come from local files and env vars, so keep control codes out.
function page(lines: string[]): string {
  return printable(lines.join('\n'), { keepLineBreaks: true });
}
