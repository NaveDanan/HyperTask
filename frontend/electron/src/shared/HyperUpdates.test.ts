import { describe, expect, it } from 'vitest';
import {
  HYPER_UPDATES_DEFAULT_URI,
  describeHyperUpdateSource,
  resolveHyperUpdateSource,
  validateHyperUpdateReleaseUri,
} from './HyperUpdates';

describe('HyperUpdates URI validation and resolution', () => {
  it('normalizes empty input to the default GitHub Releases API URI', () => {
    expect(validateHyperUpdateReleaseUri('')).toBe(HYPER_UPDATES_DEFAULT_URI);
    expect(validateHyperUpdateReleaseUri('   ')).toBe(HYPER_UPDATES_DEFAULT_URI);
  });

  it('rejects invalid schemes, credentials, fragments, and vendor hosts', () => {
    for (const invalid of [
      'not-a-url',
      'file:///C:/releases.json',
      ['javascript', ':', 'alert(1)'].join(''),
      'https://user:pass@github.com/NaveDanan/HyperTask',
      'https://github.com/NaveDanan/HyperTask/releases#latest',
      'https://hypertask.io/releases',
      'https://api.hypertask.cloud/releases',
    ]) {
      expect(() => validateHyperUpdateReleaseUri(invalid), invalid).toThrow();
    }
  });

  it('resolves GitHub API, GitHub web repo, GitHub web releases, and GHE API URIs', () => {
    expect(resolveHyperUpdateSource(HYPER_UPDATES_DEFAULT_URI)).toEqual({
      kind: 'github-api',
      paginate: true,
      apiBaseUrl: 'https://api.github.com/repos/NaveDanan/HyperTask/releases',
      webReleasesUrl: 'https://github.com/NaveDanan/HyperTask/releases',
      displaySource: 'NaveDanan/HyperTask on GitHub',
      isGitHub: true,
      allowHttp: false,
    });

    expect(resolveHyperUpdateSource('https://github.com/AcmeOrg/HyperTask-Fork/')).toMatchObject({
      kind: 'github-api',
      paginate: true,
      apiBaseUrl: 'https://api.github.com/repos/AcmeOrg/HyperTask-Fork/releases',
      webReleasesUrl: 'https://github.com/AcmeOrg/HyperTask-Fork/releases',
      displaySource: 'AcmeOrg/HyperTask-Fork on GitHub',
      isGitHub: true,
    });

    expect(resolveHyperUpdateSource('https://github.com/AcmeOrg/HyperTask.git')).toMatchObject({
      kind: 'github-api',
      apiBaseUrl: 'https://api.github.com/repos/AcmeOrg/HyperTask/releases',
      webReleasesUrl: 'https://github.com/AcmeOrg/HyperTask/releases',
    });

    expect(resolveHyperUpdateSource('https://ghe.corp.internal/api/v3/repos/team/HyperTask/releases')).toMatchObject({
      kind: 'github-api',
      paginate: true,
      apiBaseUrl: 'https://ghe.corp.internal/api/v3/repos/team/HyperTask/releases',
      webReleasesUrl: 'https://ghe.corp.internal/team/HyperTask/releases',
      displaySource: 'team/HyperTask on ghe.corp.internal',
      isGitHub: true,
    });
  });

  it('resolves custom self-hosted HTTP/HTTPS JSON release endpoints without forced pagination', () => {
    expect(resolveHyperUpdateSource('https://updates.corp.internal/hypertask/releases.json')).toEqual({
      kind: 'custom',
      paginate: false,
      apiBaseUrl: 'https://updates.corp.internal/hypertask/releases.json',
      webReleasesUrl: null,
      displaySource: 'updates.corp.internal',
      isGitHub: false,
      allowHttp: false,
    });

    expect(resolveHyperUpdateSource('http://localhost:8080/releases/')).toEqual({
      kind: 'custom',
      paginate: false,
      apiBaseUrl: 'http://localhost:8080/releases',
      webReleasesUrl: null,
      displaySource: 'localhost:8080',
      isGitHub: false,
      allowHttp: true,
    });

    expect(describeHyperUpdateSource('https://updates.corp.internal/releases.json')).toEqual({
      displaySource: 'updates.corp.internal',
      isGitHub: false,
    });
  });
});
