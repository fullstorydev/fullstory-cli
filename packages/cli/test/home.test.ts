import { describe, expect, it } from 'vitest';
import { renderHome } from '../src/home.ts';

const base = { bin: 'fullstory', version: '0.1.0', usingApiKey: false, defaultOrg: undefined };

describe('renderHome', () => {
  it('points a new person to login', () => {
    const page = renderHome({ ...base, login: undefined });
    expect(page).toContain('Get started');
    expect(page).toContain('fullstory login');
  });

  it('does not list setup', () => {
    for (const login of [undefined, { email: 'ana@acme.com', orgs: ['o-1-na1'] }]) {
      expect(renderHome({ ...base, login })).not.toContain('setup');
    }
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
});
