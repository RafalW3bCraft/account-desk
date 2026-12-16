// Test process only: no actual provider requests may leave this browser fixture.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
const fixturePath = process.env.DESK_BROWSER_FIXTURE;
const account='operator@example.test';
const gmail='https://gmail.googleapis.com/gmail/v1/users/me';
const fields=['From','Reply-To','Subject','Message-ID'];
const headers=[['From','Cedar <client@example.test>'],['Reply-To','client@example.test'],['Subject','Cedar renewal'],['Message-ID','<cedar@example.test>']].map(([name,value])=>({name,value}));
const document=revision=>({documentId:'cedar_doc',title:'Cedar renewal proposal',revisionId:revision,tabs:[{
  tabProperties:{tabId:'tab_notes',title:'Meeting notes'},
  documentTab:{body:{content:[{paragraph:{elements:[{textRun:{content:'Training scope needs confirmation.\n'}}]}}]}},
}]});
const message={id:'cedar_message',threadId:'cedar_thread',payload:{mimeType:'text/plain',headers,body:{data:Buffer.from('Can we confirm the rollout training scope?').toString('base64url')}}};
const ok = data => Response.json(data);
globalThis.fetch = async (value, options={}) => {
  const url=new URL(value);
  const state=JSON.parse(readFileSync(fixturePath,'utf8'));
  const auth=new Headers(options.headers).get('authorization');
  assert.equal(auth,'Bearer fictional-local-test-token');
  if(url.href.startsWith(gmail+'/profile')) return ok({emailAddress:account});
  if(url.origin==='https://gmail.googleapis.com' && url.pathname.endsWith('/messages')) return ok({messages:[{id:message.id,threadId:message.threadId}]});
  if(url.href.startsWith(gmail+'/messages/cedar_message?')) {
    if(url.searchParams.getAll('metadataHeaders').length>1) assert.deepEqual(url.searchParams.getAll('metadataHeaders').sort(),[...fields].sort());
    return ok({...message,snippet:'Cedar asks about training.'});
  }
  if(url.href.startsWith(gmail+'/threads/cedar_thread?')) return ok({id:message.threadId,messages:[message]});
  if(url.href===gmail+'/drafts' && options.method==='POST') {
    const {message:draft}=JSON.parse(options.body);
    assert.equal(draft.threadId,'cedar_thread');
    assert.match(Buffer.from(draft.raw,'base64url').toString(),/In-Reply-To: <cedar@example.test>/);
    state.drafts.push({id:'demo_draft',message:{id:'demo_draft_message',...draft}});
    writeFileSync(fixturePath,JSON.stringify(state));
    return ok(state.drafts.at(-1));
  }
  if(url.href.startsWith(gmail+'/drafts/demo_draft?')) return ok(state.drafts.at(-1));
  if(url.href.startsWith('https://www.googleapis.com/drive/v3/about?')) return ok({user:{emailAddress:account}});
  if(url.href.startsWith('https://www.googleapis.com/drive/v3/files?')) return ok({files:[{id:'cedar_doc',name:'Cedar renewal proposal',mimeType:'application/vnd.google-apps.document'}]});
  if(url.href.startsWith('https://docs.googleapis.com/v1/documents/cedar_doc?')) return ok(document(state.revision));
  if(url.href.startsWith('https://www.googleapis.com/calendar/v3/users/me/calendarList/primary?')) return ok({primary:true,accessRole:'owner',id:account});
  if(url.href==='https://www.googleapis.com/calendar/v3/freeBusy') return ok({calendars:{[account]:{busy:[]}}});
  throw Error('Browser fixture refused unexpected provider destination: '+url.origin+url.pathname);
};
