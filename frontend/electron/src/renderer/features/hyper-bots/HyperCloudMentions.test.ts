import { describe, expect, test } from 'vitest';
import { hyperCloudMentions } from './HyperCloudRooms';

const bots = [{ displayName: 'Ann' }, { displayName: 'Anna' }, { displayName: 'Bob Bot' }];

describe('hyperCloudMentions', () => {
  test('a complete longer name is not also read as the shorter name it starts with', () => {
    expect(hyperCloudMentions('@Anna summarize this', bots)).toEqual([{ displayName: 'Anna' }]);
    expect(hyperCloudMentions('@ann, summarize this', bots)).toEqual([{ displayName: 'Ann' }]);
  });
  test('a name inside a longer word is not a mention', () => {
    expect(hyperCloudMentions('@Annabel hello', bots)).toEqual([]);
  });
  test('names with spaces and several mentions', () => {
    expect(hyperCloudMentions('@Bob Bot reply', bots)).toEqual([{ displayName: 'Bob Bot' }]);
    expect(hyperCloudMentions('@Ann and @Bob Bot', bots)).toEqual([{ displayName: 'Ann' }, { displayName: 'Bob Bot' }]);
  });
});
