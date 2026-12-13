import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const branch = 'hackathon/dark-factory-2026';
const headings = ['Owns', 'Picks up work', 'Passes work on', 'Says no when'];
const checks = [
  [/https?:\/\/|(?:^|[\s"'`])\/[\w.-]+|\b(?:GET|POST|PUT|DELETE|PATCH)\s+\//i, 'URL or endpoint'],
  [/\b(?:HTTP\s*[1-5](?:\d\d|xx)|[1-5]\d\d\s+error|[45]xx)\b/i, 'status code'],
  [/\b[a-z]+_[a-z0-9_]+\b|\b[a-z]+[A-Z]\w*\b|["'][a-zA-Z][\w-]*["']\s*:/, 'field-like name'],
  [/\b(?:account[ -]?desk|dark factory|starfield|rafalw3bcraft|github|gmail)\b/i, 'project or provider detail'],
  [/\b(?:best|fastest|greatest|easiest|smartest|perfect)\b/i, 'unmeasurable claim']
];

export function lint(text) {
  const problems = [];
  const sections = text.replaceAll('\r', '').split(/^## /m).slice(1);
  for (const name of headings) {
    const matching = sections.filter(s => s.split('\n')[0].trim() === name);
    if (matching.length !== 1 || !matching[0].split('\n').slice(1).join('').trim()) {
      problems.push('Missing, empty or duplicate section: ' + name);
    }
  }
  text.split('\n').forEach((line, i) => {
    for (const [pattern, label] of checks) {
      if (pattern.test(line)) problems.push('Line ' + (i + 1) + ': ' + label);
    }
  });
  return problems;
}

function main() {
  const host = process.argv.includes('--host');
  const report = (name, pass, detail) => {
    console.log((pass ? 'PASS ' : 'BLOCKED ') + name + ' — ' + detail);
    if (!pass) process.exitCode = 1;
  };
  for (const role of ['planner', 'builder', 'checker']) {
    const name = 'mandates/' + role + '.md';
    try {
      const problems = lint(readFileSync(new URL(name, root), 'utf8'));
      report(name, !problems.length, problems.join(', ') || 'structure and wording checks');
    } catch { report(name, false, 'cannot read file'); }
  }
  if (!host) return;
  const run = (command, args) => spawnSync(command, args, {
    cwd: fileURLToPath(root), encoding: 'utf8', timeout: 30000, stdio: ['ignore','pipe','pipe']
  });
  const git = run('git', ['branch','--show-current']);
  report('Git', git.status === 0 && git.stdout.trim() === branch, 'expected ' + branch);
  const band = run('band', ['doctor']);
  report('BAND', band.status === 0 && !/\[(?:fail|error)\]/i.test(band.stdout + band.stderr),
    'run band doctor locally to inspect individual checks');
  const docker = run('docker', ['info']);
  const engine = docker.status === 0 ? 'docker' : run('podman',['info']).status === 0 ? 'podman' : '';
  report('Container engine', Boolean(engine), engine || 'Docker or Podman unavailable');
  console.log('Check the three seats, handoffs, recording, offline build and live tests separately.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
