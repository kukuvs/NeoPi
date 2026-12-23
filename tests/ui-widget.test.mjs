import test from 'node:test';
import assert from 'node:assert/strict';
import { filterNativeWidgets } from '../engine/extensions/neopi-ui/widget-filter.mjs';

const widget = (...lines) => ({ render: () => lines });

test('sidebar removes duplicate native SWARM content and keeps only diagnostics', () => {
  const state = {};
  const ansi = '\x1b[31m';
  const result = filterNativeWidgets([widget(
    `${ansi}SWARM BLOCKED\x1b[0m`,
    'Graph: build release',
    'Gate · user_input',
    'Reserved · 2',
    'Active 1  Held 0  Waiting 0',
    '! Нужен ответ пользователя',
    'invalid journal: checksum mismatch',
  )], true, [{ id: 'task' }], state);
  assert.deepEqual(result, ['! Нужен ответ пользователя', 'invalid journal: checksum mismatch']);
  assert.equal(state.gate, 'user_input');
});

test('duplicate filtering leaves unrelated widgets and ordinary SWARM hidden', () => {
  const other = widget('Other widget');
  assert.deepEqual(filterNativeWidgets([other, widget('SWARM OPEN', 'Active 1')], true, [{}], {}), ['Other widget']);
  assert.deepEqual(filterNativeWidgets([widget('SWARM BLOCKED', '! blocked')], true, [], {}), ['SWARM BLOCKED', '! blocked']);
});

test('without sidebar or in raw mode preserves original complete widget output', () => {
  const item = widget('SWARM BLOCKED', 'Gate · user_input', '! ask');
  assert.deepEqual(filterNativeWidgets([item], false, [{}], {}), ['SWARM BLOCKED', 'Gate · user_input', '! ask']);
  assert.deepEqual(filterNativeWidgets([item], true, [{}], { raw: true }), ['SWARM BLOCKED', 'Gate · user_input', '! ask']);
});
