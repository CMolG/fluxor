// A session whose last message asks a person, with no wall raised, is detected (JAVA-2655).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { endedOnQuestion } from '../scripts/lib/ended-on-question.mjs';

const say = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const tool = (input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input }] } });

describe('ended on a question', () => {
  test('a final message that asks a person is caught', () => {
    assert.equal(endedOnQuestion([tool({ command: 'ls' }), say('Card mismatch. Which card should this slot hold?')].join('\n')).asked, true);
    assert.equal(endedOnQuestion(say('Tell me which you want and I will proceed.')).asked, true);
  });

  test('a result that ends on "let me know if you want me to continue" is an ask', () => {
    assert.equal(endedOnQuestion(say('The parser is committed and its tests pass. Let me know if you want me to continue.')).asked, true);
  });

  test('a statement is not a question', () => {
    assert.equal(endedOnQuestion(say('Committed on wt/JAVA-1; the sweep is done.')).asked, false);
  });

  test('a session that ran done, idle or requestHuman is not caught', () => {
    const done = [tool({ command: 'node .harness/skills/autoloop/scripts/autoloop.mjs done' }), say('Anything else?')].join('\n');
    assert.equal(endedOnQuestion(done).asked, false);
    assert.equal(endedOnQuestion([tool({ operation: 'cards.requestHuman' }), say('Waiting on you?')].join('\n')).asked, false);
  });

  test('an empty or unreadable transcript is not a question', () => {
    assert.equal(endedOnQuestion('').asked, false);
    assert.equal(endedOnQuestion('not json').asked, false);
  });
});
