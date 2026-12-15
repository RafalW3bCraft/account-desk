import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {render, writeMandates} from './prepare-seats.mjs';

const seats = {planner:{harness:'Test Runtime',model:'test-one',effort:'high'},
  builder:{harness:'Test Runtime',model:'test-two'}, checker:{harness:'Test Runtime',model:'test-three'}};
test('distinct model metadata and optional effort', () => {
  const entries = Object.fromEntries(render(seats));
  assert.match(entries['planner.md'],/^Harness: Test Runtime\nModel: test-one\nEffort: high\n\n# Planner/);
  assert.match(entries['builder.md'],/^Harness: Test Runtime\nModel: test-two\n\n# Builder/);
  assert.match(entries['checker.md'],/^Harness: Test Runtime\nModel: test-three\n\n# Checker/);
});
test('requires the complete roster',()=>assert.throws(()=>render({})));
for (const [name, change] of Object.entries({
  multiline:{model:'a\nMore: x'}, empty:{model:''}, unknown:{harness:'TBD'},
  extra:{other:'value'}, url:{harness:'https://invalid.test'}, missing:{model:undefined}
})) test('rejects ' + name,()=>assert.throws(()=>render({...seats,checker:{...seats.checker,...change}})));
test('validates before writing and never replaces an existing directory',()=>{
  const temp = mkdtempSync(join(tmpdir(),'seat-test-'));
  try {
    const dest = join(temp,'mandates');
    assert.throws(()=>writeMandates({...seats,checker:null},dest));
    assert.equal(existsSync(dest),false);
    writeMandates(seats,dest);
    assert.throws(()=>writeMandates(seats,dest),{code:'EEXIST'});
    for(const [name,expected] of render(seats)) assert.equal(readFileSync(join(dest,name),'utf8'),expected);
  } finally { rmSync(temp,{recursive:true}); }
});
