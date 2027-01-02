import { test } from 'node:test';
import assert from 'node:assert/strict';

class Element {
  constructor(tag, text='') {
    this.tag = tag; this.children = []; this.attrs = {}; this.events = {}; this.className = ''; this._text = text;
    this.style = { setProperty() {} };
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      add: name => { if (!this.classList.contains(name)) this.className += ' '+name; },
      remove: name => { this.className = this.className.split(/\s+/).filter(x=>x!==name).join(' '); },
      toggle: (name, on) => on ? this.classList.add(name) : this.classList.remove(name),
    };
  }
  setAttribute(k,v) { this.attrs[k]=v; }
  addEventListener(k,fn) { this.events[k]=fn; }
  appendChild(x) { this.children.push(x); return x; }
  replaceChildren(...nodes) { this._text=''; this.children=nodes; }
  get textContent() { return this._text+this.children.map(c=>c.textContent).join(''); }
  set textContent(s) { this.children=[]; this._text=String(s); }
  getBoundingClientRect() { return {top:0,bottom:0,left:0,right:0}; }
  click() { this.events.click?.({target:this}); }
}
globalThis.window={lmx:{platform:'linux'},setInterval:()=>0,innerHeight:800,innerWidth:1000};
globalThis.document={createElement:t=>new Element(t),createElementNS:(_,t)=>new Element(t),createTextNode:t=>new Element('#text',t),addEventListener(){},removeEventListener(){}};
const {scheduleEditor}=await import('../ui/js/schedule.js');
const {nextRun}=await import('../ui/js/jobs.js');
function find(el, predicate) {
  if (predicate(el)) return el;
  for(const child of el.children) { const item=find(child,predicate); if(item)return item; }
}
test('invalid persisted time is visible and can be corrected without scheduling it first',()=>{
  const job={schedule:{kind:'daily',times:['24:99'],days:[]},enabled:true};
  let saves=0;
  const editor=scheduleEditor(job,()=>saves++);
  assert.match(editor.textContent,/Invalid time/);
  assert.match(editor.textContent,/Choose a valid daily time/);
  assert.equal(saves,0);
  assert.equal(nextRun({...job,prompt:'run',count:0,created:Date.now()},false),null);
  find(editor,el=>el.classList.contains('sc-time-btn')).click();
  const hour=find(editor,el=>el.classList.contains('tp-cell') && el.textContent==='10');
  assert.ok(hour);
  hour.click();
  assert.equal(job.schedule.times[0],'10:00');
  assert.equal(saves,1);
  assert.doesNotMatch(editor.textContent,/Choose a valid daily time/);
});
test('invalid persisted monthly day remains invalid until a day is chosen',()=>{
  const job={schedule:{kind:'monthly',times:['09:00'],dom:0},enabled:true};
  let saves=0;
  const editor=scheduleEditor(job,()=>saves++);
  assert.match(editor.textContent,/Choose a valid day of the month/);
  assert.equal(saves,0);
  find(editor,el=>el.classList.contains('sc-num') && el.textContent==='2').click();
  assert.equal(job.schedule.dom,2);
  assert.equal(saves,1);
  assert.doesNotMatch(editor.textContent,/Choose a valid day of the month/);
});
