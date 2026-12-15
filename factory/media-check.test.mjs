import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectDeck,inspectVideo} from './media-check.mjs';
const info='Pages: 4\nEncrypted: no\n';
const video={format:{format_name:'mov,mp4',duration:'300'},streams:[{codec_type:'video',width:1280,height:720,nb_read_frames:'1200'}]};
test('allows exact direct upload limits',()=>{
  assert.deepEqual(inspectDeck(50_000_000,info,'Final report'),[]);
  assert.deepEqual(inspectVideo(300_000_000,'.MP4',video),[]);
});
test('supports WebM',()=>assert.deepEqual(inspectVideo(1000,'.webm',{...video,format:{format_name:'matroska,webm',duration:'5'}}),[]));
for(const [name,input] of Object.entries({oversize:[50_000_001,info,'Final'],draft:[1,info,'Run pending'],locked:[1,info.replace('no','yes'),'Final'],empty:[1,info,' ']}))
  test('flags '+name+' deck',()=>assert.ok(inspectDeck(...input).length));
for (const [name,input] of Object.entries({
  oversize:[300_000_001,'.mp4',video], renamed:[1,'.webm',video],
  long:[1,'.mp4',{...video,format:{...video.format,duration:'300.01'}}],
  unknown:[1,'.mp4',{...video,format:{format_name:'mp4'}}],
  audio:[1,'.mp4',{...video,streams:[{codec_type:'audio'}]}],
  still:[1,'.mp4',{...video,streams:[{...video.streams[0],disposition:{attached_pic:1}}]}],
  damaged:[1,'.mp4',{...video,streams:[{...video.streams[0],nb_read_frames:'N/A'}]}]
})) test('flags '+name+' video',()=>assert.ok(inspectVideo(...input).length));
