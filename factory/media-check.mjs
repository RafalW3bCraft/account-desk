// Check local file properties only. This command never uploads or edits media.
import {statSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {extname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function inspectDeck(bytes, info, text) {
  const errors = [];
  if (!(bytes > 0 && bytes <= 50_000_000)) errors.push('Provide a PDF within 50 MB.');
  if (!/^Pages:\s+[1-9]\d*\s*$/m.test(info) || !/^Encrypted:\s+no\s*$/m.test(info))
    errors.push('Provide a readable, unencrypted PDF with pages.');
  if (/design draft|run pending|preparation only|run not started/i.test(text))
    errors.push('Replace draft slides with measured run evidence.');
  if (!text.trim()) errors.push('Check slide contents manually. Text could not be extracted.');
  return errors;
}

export function inspectVideo(bytes, extension, metadata) {
  const errors = [];
  if (!(bytes > 0 && bytes <= 300_000_000)) errors.push('Use a video within 300 MB for direct upload.');
  const formats = (metadata.format?.format_name || '').split(',');
  const format = extension.toLowerCase();
  if (!['.mp4','.webm'].includes(format) || !formats.includes(format.slice(1)))
    errors.push('Use MP4 or WebM with the matching extension.');
  const seconds = Number(metadata.format?.duration);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 300)
    errors.push('Verify playback duration is positive and at most five minutes.');
  const tracks = metadata.streams || [];
  if (!tracks.some(t=>t.codec_type==='video' && !t.disposition?.attached_pic &&
      t.width>0 && t.height>0 && Number(t.nb_read_frames)>1))
    errors.push('A playable moving video track is required.');
  return errors;
}

function run(cmd,args) {
  const p = spawnSync(cmd,args,{encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
  if (p.status !== 0 || p.error || (cmd === 'ffprobe' && p.stderr.trim()))
    throw Error(cmd + ' failed. Check installation and local input.');
  return p.stdout;
}

function check(file,kind) {
  if (!file) throw Error('Missing local ' + kind + '.');
  const path=resolve(file);
  const stat=statSync(path);
  if (!stat.isFile()) throw Error('Expected a regular file.');
  const ext=extname(path).toLowerCase();
  if (kind==='deck') {
    if (ext!=='.pdf' || stat.size>50_000_000) throw Error('Provide a PDF within 50 MB.');
    return inspectDeck(stat.size,run('pdfinfo',[path]),run('pdftotext',[path,'-']));
  }
  if (stat.size>300_000_000 || !['.mp4','.webm'].includes(ext))
    throw Error('Provide an MP4 or WebM within 300 MB for direct upload.');
  const json=run('ffprobe',['-v','error','-protocol_whitelist','file','-count_frames',
    '-show_entries','format=format_name,duration:stream=codec_type,width,height,nb_read_frames:stream_disposition=attached_pic','-of','json',path]);
  return inspectVideo(stat.size,ext,JSON.parse(json));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  for (const [kind,file] of [['deck',process.argv[2]],['video',process.argv[3]]]) {
    let errors;
    try { errors=check(file,kind); } catch (e) { errors=[e.code || e.message]; }
    if (errors.length) process.exitCode=1;
    console.log(kind,errors.length?'REVIEW — '+errors.join(' '):'file checks passed');
  }
  console.log('Manually verify room footage, handoff, outcome, cost, defect, stage and privacy. File checks cannot certify them.');
}
