// Calendar policy uses instants for conflict checks and local civil dates for
// search windows and business hours. Never infer an ambiguous wall time.
const calendarMinute = 60000;
const calendarDay = 86400000;
const calendarHalfHour = 30 * calendarMinute;

export function calendarFormatter(zone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, calendar: 'iso8601', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}
function calendarParts(formatter, instant) {
  return Object.fromEntries(formatter.formatToParts(instant).map(({type,value}) => [type,value]));
}
function calendarWall(parts) {
  return Date.UTC(+parts.year,+parts.month-1,+parts.day,+parts.hour,+parts.minute);
}
export function calendarWallString(formatter, instant) {
  const p = calendarParts(formatter,instant);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export function calendarInstants(formatter, input) {
  if (typeof input !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(input)) return [];
  const wall = Date.parse(`${input}:00Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0,16)!==input) return [];
  const candidates = new Set();
  for (const distance of [-36,-18,0,18,36]) {
    const sample = wall+distance*60*calendarMinute;
    const instant = wall-(calendarWall(calendarParts(formatter,sample))-sample);
    if (calendarWallString(formatter,instant)===input) candidates.add(instant);
  }
  return [...candidates].sort((a,b)=>a-b);
}
export function calendarWeekEnd(formatter, first) {
  const sameWallNextWeek = calendarWall(calendarParts(formatter,first))+7*calendarDay;
  // If the final wall minute is in a DST gap, end at the first representable
  // local minute after it. A repeated end minute ends at its first instant.
  for(let offset=0;offset<=180;offset++) {
    const local = new Date(sameWallNextWeek+offset*calendarMinute).toISOString().slice(0,16);
    const [end] = calendarInstants(formatter,local);
    if(end!==undefined) return end;
  }
  throw new RangeError('Could not resolve the end of the calendar search.');
}
export function calendarConflict(busy,start,end) {
  return busy.some(([from,to])=>from<end && to>start);
}
export function calendarSlots({formatter,first,end,busy,any=false,limit=5}) {
  const slots=[];
  for(let t=first;t+calendarHalfHour<=end && slots.length<limit;t+=calendarMinute) {
    const p=calendarParts(formatter,t);
    if (p.minute!=='00' && p.minute!=='30') continue;
    if(!any) {
      const hour=`${p.hour}:${p.minute}`;
      if(p.weekday==='Sat' || p.weekday==='Sun' || hour<'09:00' || hour>'16:30') continue;
      if(calendarWall(calendarParts(formatter,t+calendarHalfHour))-calendarWall(p)!==calendarHalfHour) continue;
    }
    if(!calendarConflict(busy,t,t+calendarHalfHour)) slots.push(new Date(t).toISOString());
  }
  return slots;
}
