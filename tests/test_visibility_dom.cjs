/* Renderer unit regression: inspect generated text/attributes, not just CSS. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('web/static/js/house.js','utf8');
class Element {
  constructor(){this.children=[];this.attributes={};this.dataset={};this.classList={toggle(){}};this.html='';}
  set innerHTML(value){this.html=value;this.children=[];}
  get innerHTML(){return this.html;}
  setAttribute(k,v){this.attributes[k]=v;}
  appendChild(child){this.children.push(child);}
}
test('hiding own and opponent cards removes face markup, accessible labels and data attributes',()=>{
  const nodes={'your-hand':new Element(),'opponents-area':new Element()};
  const ctx={document:{getElementById:id=>nodes[id],createElement:()=>new Element()},
    getSuitClass:()=>'',getSuitSymbol:s=>s};
  vm.createContext(ctx);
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
