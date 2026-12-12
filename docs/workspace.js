import {initial,act,slots,clients} from './agent.js';

export function empty(){
  return {client:'acme', accounts:{acme:initial(),north:initial()}};
}
export const occupied = db => Object.values(db.accounts).map(s=>s.booking).filter(Boolean);
export const available = db => slots(new Date(),occupied(db));

// Commit the whole action group together. A failed step leaves the previous view intact.
export function transition(db,steps){
  const candidate=structuredClone(db);
  const id=candidate.client;
  if(!Object.hasOwn(clients,id))throw Error('Unknown client');
  for(const [action,data] of steps){
    const state=candidate.accounts[id];
    if(action==='book' && state.booking && state.booking!==data.slot)throw Error('Follow-up already booked.');
    act(state,id,action,data,occupied(candidate));
  }
  return candidate;
}
