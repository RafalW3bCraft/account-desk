import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lint} from './preflight.mjs';
const good = ['Owns','Picks up work','Passes work on','Says no when']
  .map(section => '## ' + section + '\nCheck relevant evidence.\n').join('');
test('allows ordinary prose, counts and CRLF', () => {
  assert.deepEqual(lint(good.replaceAll('\n', '\r\n') + '500 users'), []);
});
for (const [name, sample] of Object.entries({
  missing: good.slice(9), duplicate: good + good, empty: good.replace('Check relevant evidence.', ' '),
  endpoint: good + 'GET /widgets', status: good + 'HTTP 409',
  field: good + 'item_id', mixedCase: good + 'itemCount', project: good + 'Account Desk',
  hype: good + 'fastest'
})) test('flags ' + name, () => assert.ok(lint(sample).length));
