import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderHome } from '../src/home.ts';

const base = {
  bin: 'fullstory',
  version: '0.1.0',
  usingApiKey: false,
  defaultOrg: undefined,
  loginProblem: undefined,
};

describe('renderHome', () => {
  it('points a new person to login', () => {
    const page = renderHome({ ...base, login: undefined });
    expect(page).toContain('Get started');
    expect(page).toContain('fullstory login');
  });

  it('shows what to fix instead of Get started when the login file must be moved first', () => {
    const problem = 'A is a folder, not a login file. Move or remove it, then run fullstory login.';
    const page = renderHome({ ...base, login: undefined, loginProblem: problem });
    expect(page).toContain(problem);
    expect(page).not.toContain('Get started');
  });

  it('does not list setup', () => {
    for (const login of [undefined, { email: 'ana@acme.com', orgs: ['o-1-na1'] }]) {
      expect(renderHome({ ...base, login })).not.toContain('setup');
    }
  });

  it('keeps control codes in the email and org off the terminal', () => {
    const page = renderHome({
      ...base,
      login: { email: 'ana@acme.com\x1b]0;title\x07\x1b[2J', orgs: ['o-1-na1'] },
      defaultOrg: 'o-1-na1\x1b[1A',
    });
    expect(page).toContain('Fullstory CLI 0.1.0 · ana@acme.com · org o-1-na1');
    expect(page).not.toContain('\x1b');
    expect(page).not.toContain('\x07');
  });

  it('shows who is logged in and which org commands use', () => {
    const page = renderHome({
      ...base,
      login: { email: 'ana@acme.com', orgs: ['o-1-na1', 'o-2-na1'] },
      defaultOrg: 'o-1-na1',
    });
    expect(page).toContain('Fullstory CLI 0.1.0 · ana@acme.com · org o-1-na1 (2 orgs)');
    expect(page).not.toContain('Get started');
  });

  it('counts the orgs it is given', () => {
    const page = renderHome({
      ...base,
      login: { email: 'ana@acme.com', orgs: ['o-1-na1'] },
      defaultOrg: 'o-1-na1',
    });
    expect(page).toContain('ana@acme.com · org o-1-na1\n');
  });

  it('names the API key when one is set', () => {
    const page = renderHome({ ...base, usingApiKey: true, login: undefined });
    expect(page).toContain('API key from FULLSTORY_API_KEY');
  });

  it('lists every topic the plugins declare, with its description', () => {
    const pluginsDir = new URL('../../../plugins/', import.meta.url);
    const topics = readdirSync(pluginsDir).flatMap(plugin => {
      const pjson = JSON.parse(
        readFileSync(new URL(`${plugin}/package.json`, pluginsDir), 'utf8'),
      ) as { oclif: { topics: Record<string, { description: string }> } };
      return Object.entries(pjson.oclif.topics).filter(([name]) => !name.includes(':'));
    });
    expect(topics.length).toBeGreaterThan(0);
    const page = renderHome({
      ...base,
      login: { email: 'ana@acme.com', orgs: ['o-1-na1'] },
      defaultOrg: 'o-1-na1',
    });
    for (const [name, topic] of topics) {
      expect(page).toMatch(new RegExp(`\\n {4}${name} +${topic.description}\\n`));
    }
  });
});
