import { describe, expect, it } from 'vitest';
import { hostsFor } from '../src/wizard/hosts.ts';

describe('hostsFor', () => {
  it('derives the NA hosts from the API URL', () => {
    expect(hostsFor('https://api.fullstory.com')).toEqual({
      api: 'https://api.fullstory.com',
      app: 'https://app.fullstory.com',
      capture: { host: 'fullstory.com', script: 'edge.fullstory.com/s/fs.js' },
      subtextMcp: 'https://api.fullstory.com/mcp/subtext',
      telemetry: 'https://api.fullstory.com/subtext/telemetry',
      firstEvent: 'https://api.fullstory.com/subtext/install/first-event',
    });
  });

  it('derives the EU hosts from the EU API URL', () => {
    const hosts = hostsFor('https://api.eu1.fullstory.com');
    expect(hosts.app).toBe('https://app.eu1.fullstory.com');
    expect(hosts.capture).toEqual({
      host: 'eu1.fullstory.com',
      script: 'edge.eu1.fullstory.com/s/fs.js',
    });
    expect(hosts.subtextMcp).toBe('https://api.eu1.fullstory.com/mcp/subtext');
  });

  it('ignores a trailing path on the API URL', () => {
    expect(hostsFor('https://api.example.test/').telemetry).toBe(
      'https://api.example.test/subtext/telemetry',
    );
  });

  it('uses the API origin for the app when the host has no api. prefix', () => {
    expect(hostsFor('http://localhost:8080').app).toBe('http://localhost:8080');
  });
});
