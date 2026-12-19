import { expect, it, vi } from 'vitest';
import { hyperHubMentionResolver } from './HyperHubLinks';
const issue = { evidenceId: 'A', key: 'ENG-9', instance: 'https://jira.example/team', url: 'https://jira.example/team/browse/ENG-9' };
it('resolves bare keys in a single instance and canonical URLs across instances', () => {
  const other = { ...issue, evidenceId: 'B', instance: 'https://other.example', url: 'https://other.example/browse/ENG-9' };
  expect(hyperHubMentionResolver([issue])('Send logs for ENG-9.')).toEqual(['A']);
  const resolve = hyperHubMentionResolver([issue, other]);
  expect(resolve('Send logs for ENG-9.')).toEqual([]);
  expect(resolve('See ' + issue.url + '?view=all.')).toEqual(['A']);
});
it.each(['https://external.example/ENG-9', 'https://jira.example/other/browse/ENG-9',
  'https://jira.example.evil.test/team/browse/ENG-9', 'https://user@jira.example/team/browse/ENG-9'])('rejects %s', url => {
  expect(hyperHubMentionResolver([issue])(url)).toEqual([]);
});
it('compares cached URL origins and paths separately', () => {
  const resolve = hyperHubMentionResolver([{ ...issue, url: 'blob:https:123/browse/ENG-9' }]);
  expect(resolve('https://0.0.0.123https:123/browse/ENG-9')).toEqual([]);
});
it('reads each alias once across multiple messages and returns independent matches', () => {
  const readUrl = vi.fn(() => issue.url);
  const alias = { ...issue, get url() { return readUrl(); } };
  const text = `See ${issue.url}?view=all, https://other.example/ENG-9 and ${issue.url}#comments.`;
  const resolve = hyperHubMentionResolver([alias]);
  expect(resolve(text)).toEqual(['A']);
  expect(resolve('https://external.example/ENG-9')).toEqual([]);
  expect(resolve(issue.url)).toEqual(['A']);
  expect(readUrl).toHaveBeenCalledOnce();
});
it('keeps all evidence IDs for a shared alias, sorted and deduplicated', () => {
  const resolve = hyperHubMentionResolver([{ ...issue, evidenceId: 'B' }, issue]);
  expect(resolve('ENG-9')).toEqual(['A', 'B']);
  expect(resolve(issue.url)).toEqual(['A', 'B']);
  expect(resolve('ENG-9 and ' + issue.url)).toEqual(['A', 'B']);
});
it('stops URL matching at a malformed cached alias without losing bare keys', () => {
  const resolve = hyperHubMentionResolver([{ ...issue, url: 'invalid' }, issue]);
  expect(resolve(issue.url)).toEqual([]);
  expect(resolve('ENG-9')).toEqual(['A']);
});
