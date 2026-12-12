const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const source=fs.readFileSync('web/static/js/house.js','utf8');
class Element {
  constructor(){this.children=[];this.listeners=new Map();this.dataset={};this.disabled=true;this.html='';const classes=new Set();this.classList={add:(...s)=>s.forEach(x=>classes.add(x)),remove:(...s)=>s.forEach(x=>classes.delete(x)),contains:s=>classes.has(s)};}
  set innerHTML(v){this.html=v;this.children=[];} get innerHTML(){return this.html;}
  addEventListener(k,f){this.listeners.set(k,f);} removeEventListener(k,f){if(this.listeners.get(k)===f)this.listeners.delete(k);}
  appendChild(c){this.children.push(c);} click(){if(!this.disabled)this.listeners.get('click')?.();}
}
function setup(phase,legal){
  const nodes=Object.fromEntries(['prompt-area','prompt-text','prompt-buttons','phase-title','deck-count'].map(k=>[k,new Element()]));
  const state={phase,legal,your_index:2,your_name:'You',own_hand:[1,3].map(position=>({position,known:false})),opponents:[{index:0,name:'Other',cards:[0,2,3].map(position=>({position,known:false}))}],king_targets:[3,0,2]};
  const own=state.own_hand.map(c=>Object.assign(new Element(),{dataset:{position:String(c.position)}}));
  const other=state.opponents[0].cards.map(c=>Object.assign(new Element(),{dataset:{position:String(c.position),oppIndex:'0'}}));
  const all=[...own,...other],submitted=[];
  const document={getElementById:k=>nodes[k],createElement:()=>Object.assign(new Element(),{disabled:false}),
    querySelectorAll:s=>s==='.card-selected'?all.filter(c=>c.classList.contains('card-selected')):s.startsWith('#your-hand')?own:other,
    querySelector:s=>{if(s==='.deck-card')return {parentElement:{querySelector:()=>({append(){}})}};const pos=s.match(/data-position="(\d+)"/);return (s.startsWith('#your-hand')?own:other).find(c=>c.dataset.position===pos?.[1]);}};
  const ctx={document,currentState:state,submitAction:a=>{if(a)submitted.push(a);},renderState(){},heldRect(){},window:{},getSuitClass:s=>s==='Hearts'?'suit-red':'suit-black',getSuitSymbol:s=>s==='Hearts'?'♥':'♣',escapeHtml:s=>String(s).replace(/</g,'&lt;')};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('web/static/arcade/deck.js','utf8'),ctx);
  vm.runInContext(source.slice(source.indexOf('function markSelected('),source.indexOf('function spotName('))+
    source.slice(source.indexOf('function renderDecision('),source.indexOf('function renderResults('))+
    source.slice(source.indexOf('function buildCardInner('),source.indexOf('function renderLog('))+
    source.slice(source.indexOf('function addButton('),source.indexOf('function getSuitClass('))+
    source.slice(source.indexOf('let activeClickHandlers'),source.indexOf('function slotElement(')),ctx);
  vm.runInContext(fs.readFileSync('web/static/js/card-preview.js','utf8'),ctx);
  return {ctx,state,nodes,own,other,submitted,enabled:()=>all.filter(c=>!c.disabled).map(c=>[c.dataset.oppIndex===undefined?2:0,Number(c.dataset.position)]),selected:()=>all.filter(c=>c.classList.contains('card-selected')).map(c=>[c.dataset.oppIndex===undefined?2:0,Number(c.dataset.position)]),render(){ctx.clearCardClickHandlers();ctx.renderDecision(state);}};
}
test('checked swap backs include artwork immediately, both gapped targets stay selected, and reconnect clears old faces',()=>{
  const f=setup('king_decide',[{kind:'keep',args:[]},{kind:'confirm_swap',args:[]}]);f.render();
  assert.equal((f.nodes['prompt-text'].html.match(/class="card-art"/g)||[]).length,2);
  assert.equal((f.nodes['prompt-text'].html.match(/Face-down card/g)||[]).length,2);
  assert.deepEqual(f.selected(),[[2,3],[0,2]]);assert.deepEqual(f.enabled(),[]);
  f.state.own_hand[1]={position:3,known:true,rank:'6',suit:'Clubs'};
  f.state.opponents[0].cards[1]={position:2,known:true,rank:'2',suit:'Hearts'};f.render();
  assert.match(f.nodes['prompt-text'].html,/card-face/);assert.match(f.nodes['prompt-text'].html,/clubs-6\.webp/);assert.match(f.nodes['prompt-text'].html,/hearts-2\.webp/);
  f.state.own_hand[1]={position:3,known:false};f.state.opponents[0].cards[1]={position:2,known:false};f.render();
  assert.doesNotMatch(f.nodes['prompt-text'].html,/card-face|clubs-6|hearts-2|6 of Clubs|2 of Hearts/);
  f.ctx.clearCardClickHandlers();assert.deepEqual(f.selected(),[]);
});
test('king target stages highlight only occupied legal candidates and submit visual positions',()=>{
  const legal=[{kind:'skip_power',args:[]},{kind:'king_peek',args:[3,0,2]}];
  const f=setup('king_target',legal);f.render();assert.deepEqual(f.enabled(),[[2,3]]);
  f.own[0].click();assert.deepEqual(f.submitted,[]);
  f.own[1].click();assert.deepEqual(f.enabled(),[[2,3],[0,2]]);assert.deepEqual(f.selected(),[[2,3]]);
  f.other[1].click();assert.deepEqual(f.submitted,[legal[1]]);
  f.render();assert.deepEqual(f.enabled(),[[2,3]]);assert.deepEqual(f.selected(),[]);
  f.nodes['prompt-buttons'].children[0].click();assert.deepEqual(f.submitted.at(-1),legal[0]);
});
test('blind swap stages constrain partners, reset selection, and preserve owner/slot canonical ordering',()=>{
  const legal=[{kind:'skip_power',args:[]},{kind:'swap',args:[0,2,2,3]}];
  const f=setup('blind_swap',legal);f.render();assert.deepEqual(f.enabled(),[[2,3],[0,2]]);
  f.own[1].click();assert.deepEqual(f.enabled(),[[0,2]]);assert.deepEqual(f.selected(),[[2,3]]);
  f.nodes['prompt-buttons'].children.find(b=>b.textContent==='Choose again').click();assert.deepEqual(f.enabled(),[[2,3],[0,2]]);assert.deepEqual(f.selected(),[]);
  f.other[1].click();assert.deepEqual(f.enabled(),[[2,3]]);f.own[1].click();assert.deepEqual(f.submitted,[legal[1]]);
  f.render();assert.deepEqual(f.selected(),[]);
});
