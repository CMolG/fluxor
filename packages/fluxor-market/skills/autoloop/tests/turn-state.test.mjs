// Which background tasks a transcript shows still running, as Claude Code writes the lines that start and end them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pendingTasks } from '../scripts/lib/turn-state.mjs';

const result = (text) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: text }] } });
const notice = (id, status) => JSON.stringify({ type: 'user', message: { content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>` } });
const said = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }], stop_reason: 'end_turn' } });

test('a command run in the background, one moved there by its timeout, and a monitor are pending until they finish', () => {
  const lines = [
    result('Command running in background with ID: b1kkmzu0z. Output is being written to: /tmp/x.output'),
    result('Command did not complete within its 120s timeout and was moved to the background (ID: ba098vkuw). Output is being written to: /tmp/y'),
    said('Waiting for the checks.'),
  ];
  assert.deepEqual(pendingTasks(lines.join('\n')).sort(), ['b1kkmzu0z', 'ba098vkuw']);
  assert.deepEqual(pendingTasks([...lines, notice('b1kkmzu0z', 'completed')].join('\n')), ['ba098vkuw']);
  assert.deepEqual(pendingTasks([...lines, notice('b1kkmzu0z', 'completed'), notice('ba098vkuw', 'failed')].join('\n')), []);
});

// Lines as Claude Code wrote them in loop transcripts and in a session's own background agent (2026-11-20..25).
test('the real shapes: a monitor, a timed-out command and a background subagent, and their notices', () => {
  const lines = [
    result('Monitor started (task bqdj0ss80, expires in 30m unless the source ends first).'),
    result('Command did not complete within its 120s timeout and was moved to the background (ID: ba098vkuw). Output is being written to: C:\\Users\\x\\tasks\\ba098vkuw.output'),
    result('Async agent launched successfully. (This tool result is internal metadata.)\nagentId: ac88cc0026dc08485 (internal ID)\nThe agent is working in the background.'),
  ];
  assert.deepEqual(pendingTasks(lines.join('\n')).sort(), ['ac88cc0026dc08485', 'ba098vkuw', 'bqdj0ss80']);
  const done = [...lines, notice('ac88cc0026dc08485', 'completed'), notice('ba098vkuw', 'completed')];
  assert.deepEqual(pendingTasks(done.join('\n')), ['bqdj0ss80']);
});

test('a foreground subagent, which no notice ever ends, is not a task left running', () => {
  const foreground = result('The review is done: approve.\nagentId: ac88cc0026dc08485 (for resuming to continue this agent\'s work if needed)');
  assert.deepEqual(pendingTasks(foreground), []);
});

test('a monitor event is not its end', () => {
  const lines = [result('Monitor started (task bqdj0ss80, timeout 3600000ms).'), notice('bqdj0ss80', 'running')];
  assert.deepEqual(pendingTasks(lines.join('\n')), ['bqdj0ss80']);
});

test('a session that started nothing waits on nothing, and a half-written line is skipped', () => {
  assert.deepEqual(pendingTasks([result('ok'), said('Done for now.'), '{"type":"us'].join('\n')), []);
  assert.deepEqual(pendingTasks(''), []);
});

test('text the model wrote is not a task it started', () => {
  assert.deepEqual(pendingTasks(said('I will run it in background with ID: abcdef123 later')), []);
});
