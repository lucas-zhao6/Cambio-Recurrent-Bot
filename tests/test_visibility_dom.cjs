/* Renderer unit regression: inspect generated text/attributes, not just CSS. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('web/static/js/house.js','utf8');
class Element {
  constructor(){this.children=[];this.attributes={};this.dataset={};this.style={};this.classList={toggle(){},add(){}};this.html='';}
  set innerHTML(value){this.html=value;this.children=[];}
  get innerHTML(){return this.html;}
  setAttribute(k,v){this.attributes[k]=v;}
  getAttribute(k){return this.attributes[k]||null;}
  appendChild(child){this.children.push(child);}
}
test('hiding own and opponent cards removes face markup, accessible labels and data attributes',()=>{
  const nodes={'your-hand':new Element(),'opponents-area':new Element()};
  const ctx={document:{getElementById:id=>nodes[id],createElement:()=>new Element()},
    getSuitClass:()=>'',getSuitSymbol:s=>s};
  ctx.window = {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('web/static/arcade/deck.js','utf8'),ctx);
  vm.runInContext(fs.readFileSync('web/static/js/player-label.js','utf8'),ctx);
  vm.runInContext(source.slice(source.indexOf('function labelCard('),source.indexOf('function submitAction('))+
    source.slice(source.indexOf('function renderOpponents('),source.indexOf('function buildPromptCard(')),ctx);
  const face={position:0,known:true,rank:'PRIVATE_RANK',suit:'PRIVATE_SUIT'};
  ctx.renderHand([face]);ctx.renderOpponents([{index:1,name:'Opponent',hand_size:1,cards:[face]}]);
  assert.match(JSON.stringify(nodes),/PRIVATE_RANK/);
  const back={position:0,known:false};
  ctx.renderHand([back]);ctx.renderOpponents([{index:1,name:'Opponent',hand_size:1,cards:[back]}]);
  assert.doesNotMatch(JSON.stringify(nodes),/PRIVATE_RANK|PRIVATE_SUIT|card-face/);
  assert.match(JSON.stringify(nodes),/unknown card/);
});

test('growing hands retain every position in stable grid order and accessible scroll regions',()=>{
  const nodes={'your-hand':new Element(),'opponents-area':new Element()};
  const ctx={document:{getElementById:id=>nodes[id],createElement:()=>new Element()},getSuitClass:()=>'',getSuitSymbol:s=>s};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('web/static/js/player-label.js','utf8'),ctx);
  vm.runInContext(source.slice(source.indexOf('function labelCard('),source.indexOf('function submitAction('))+
    source.slice(source.indexOf('function renderOpponents('),source.indexOf('function buildPromptCard(')),ctx);
  for(const count of [4,5,6,7,12,49]){
    const cards=Array.from({length:count},(_,position)=>({position,known:false}));
    ctx.renderHand(cards);ctx.renderOpponents([{index:1,name:'Other',hand_size:count,cards}]);
    const own=nodes['your-hand'];const opp=nodes['opponents-area'].children[0].children[0];
    assert.equal(own.children.length,count);assert.equal(opp.children.length,count);
    assert.deepEqual(own.children.map(c=>c.dataset.position),count===4?[2,3,0,1]:[2,3,4,0,1,...Array.from({length:count-5},(_,i)=>i+5)]);
    assert.equal(own.tabIndex,count>6?0:-1);
    assert.equal(/Scroll for more/.test(own.attributes['aria-label']),count>6);
    assert.doesNotMatch(JSON.stringify(nodes),/card-face/);
  }
});

test('sparse hands retain their original cells, scroll capacity and no visible number badges',()=>{
  const nodes={'your-hand':new Element(),'opponents-area':new Element()};
  const ctx={document:{getElementById:id=>nodes[id],createElement:()=>new Element()},getSuitClass:()=>'',getSuitSymbol:s=>s};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('web/static/js/player-label.js','utf8'),ctx);
  vm.runInContext(source.slice(source.indexOf('function labelCard('),source.indexOf('function submitAction('))+
    source.slice(source.indexOf('function renderOpponents('),source.indexOf('function buildPromptCard(')),ctx);
  const cards=[1,3,7].map(position=>({position,known:false}));
  ctx.renderHand(cards,8);ctx.renderOpponents([{index:1,name:'Other',hand_size:3,hand_capacity:8,cards}]);
  for(const grid of [nodes['your-hand'],nodes['opponents-area'].children[0].children[0]]){
    assert.equal(grid.children.length,3);
    assert.equal(grid.tabIndex,0);
    assert.match(grid.attributes['aria-label'],/Scroll for more/);
    const cells=Object.fromEntries(grid.children.map(c=>[c.dataset.position,[c.style.gridRow,c.style.gridColumn]]));
    assert.deepEqual(cells,{'1':['2','2'],'3':['1','2'],'7':['3','2']});
    assert.doesNotMatch(JSON.stringify(grid),/card-pos-label/);
    assert.ok(grid.children.every(c=>c.attributes['aria-label'].includes('unknown card')));
  }
});
