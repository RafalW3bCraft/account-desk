import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {lint} from './preflight.mjs';

const roles = ['planner', 'builder', 'checker'];
function field(value, name) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9 ._+:/-]{0,95}$/.test(value) ||
      value !== value.trim() || /^(?:example|unknown|null|none|placeholder|tbd|todo|replace.*|default)$/i.test(value) ||
      /:\/\/|^(?:sk-|ghp_|github_pat_)/i.test(value)) {
    throw new Error('Invalid or missing ' + name + '. Use only confirmed non-secret seat metadata.');
  }
  return value;
}

export function render(roster) {
  if (!roster || Object.keys(roster).sort().join() !== [...roles].sort().join()) {
    throw new Error('Expected exactly planner, builder and checker.');
  }
  return roles.map(role => {
    const seat = roster[role];
    if (!seat || Object.keys(seat).some(k => !['harness','model','effort'].includes(k))) {
      throw new Error('Unexpected seat configuration for ' + role);
    }
    const source = readFileSync(new URL('../mandates/' + role + '.md', import.meta.url), 'utf8');
    if (lint(source).length || /^(Harness|Model|Effort):/mi.test(source)) throw new Error('Review template: ' + role);
    const lines = ['Harness: ' + field(seat.harness, 'harness'), 'Model: ' + field(seat.model, 'model')];
    if (Object.hasOwn(seat,'effort')) lines.push('Effort: ' + field(seat.effort, 'effort'));
    return [role + '.md', lines.join('\n') + '\n\n' + source];
  });
}

export function writeMandates(roster, output) {
  const files = render(roster);
  mkdirSync(output, {recursive:false, mode:0o700});
  for (const [name, text] of files) writeFileSync(join(output,name), text, {flag:'wx',mode:0o600});
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node factory/prepare-seats.mjs ROSTER.json NEW_DIRECTORY');
    const raw = readFileSync(process.argv[2],'utf8');
    let roster;
    try { roster = JSON.parse(raw); } catch { throw new Error('Invalid roster JSON'); }
    writeMandates(roster, resolve(process.argv[3]));
    console.log('Three files prepared. Compare each with the actual BAND seat before use. No room or run started.');
  } catch (e) {
    console.error(e.code || e.message);
    process.exitCode = 1;
  }
}
