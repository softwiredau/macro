import { describe, expect, it } from 'vitest';
import { parseGithubPrUrl } from './prKey';

describe('parseGithubPrUrl', () => {
  it('reads owner, repo, and number from a github.com pull request URL', () => {
    expect(
      parseGithubPrUrl('https://github.com/macro-inc/macro/pull/42')
    ).toEqual({ owner: 'macro-inc', repo: 'macro', number: 42 });
    expect(
      parseGithubPrUrl('https://www.github.com/macro-inc/macro/pull/42/files')
    ).toEqual({ owner: 'macro-inc', repo: 'macro', number: 42 });
  });

  it('rejects lookalike hosts and URLs that only mention github.com in the path', () => {
    expect(
      parseGithubPrUrl(
        'https://evil.example/github.com/macro-inc/macro/pull/42'
      )
    ).toBeNull();
    expect(
      parseGithubPrUrl('https://notgithub.com/macro-inc/macro/pull/42')
    ).toBeNull();
    expect(
      parseGithubPrUrl(
        'https://github.com.evil.example/macro-inc/macro/pull/42'
      )
    ).toBeNull();
    expect(parseGithubPrUrl('javascript:alert(1)//github.com/a/b/pull/1')).toBe(
      null
    );
  });
});
