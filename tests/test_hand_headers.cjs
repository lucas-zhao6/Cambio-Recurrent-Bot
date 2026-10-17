const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('web/static/js/table-preview.js','utf8');
function fixture(columns){
  const writes=[],reads=[];
  const label={dataset:{},style:new Proxy({},{set:(o,k,v)=>{writes.push([k,v]);o[k]=v;return true;}}),getBoundingClientRect(){reads.push({...this.style});return {left:100,width:134};}};
  const grid={children:columns.map(c=>({style:{gridColumn:String(c)}})),classList:{contains:()=>true},getBoundingClientRect:()=>({left:100})};
  const hand={querySelector:s=>s.includes('grid')?grid:label,getBoundingClientRect:()=>({left:100})};
  const ctx={hand,rail:{querySelectorAll:()=>[]},getComputedStyle:()=>({gridTemplateColumns:'62px 62px 62px',columnGap:'10px',paddingLeft:'3px'})};
  vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('    const headerSpans='),source.indexOf('    function sync(){')),ctx);
  return {ctx,grid,label,writes,reads};
}
test('header centers over occupied columns including gaps and overflow rows',()=>{
  for(const [columns,left,width] of [[[1,2,1,2],3,134],[[1,2,3],3,206],[[2,2],39,134],[[1,3],3,206],[[3,3],111,134]]){
    const f=fixture(columns);f.ctx.alignHeaders();
    assert.equal(f.label.style.transform,`translateX(${left}px)`);assert.equal(f.label.style.width,`${width}px`);
    assert.ok(f.grid.children.every(c=>Object.keys(c.style).length===1),'card geometry is never written');
  }
});
test('empty hands retain their last span, or use the opening two-column fallback',()=>{
  const f=fixture([]);f.ctx.alignHeaders();assert.equal(f.label.style.width,'134px');
  f.grid.children=[{style:{gridColumn:'3'}}];f.ctx.alignHeaders();f.grid.children=[];f.ctx.alignHeaders();
  assert.equal(f.label.style.width,'134px');assert.equal(f.label.style.transform,'translateX(111px)');
});
test('rebuilt headers start from the last rendered box before transitioning to the new span',()=>{
  const f=fixture([2]);f.ctx.alignHeaders(new Map([['self',{left:3,width:134}]]));
  assert.deepEqual(f.reads[0],{transition:'none',width:'134px',transform:'translateX(3px)'});
  assert.equal(f.label.style.transition,'');assert.equal(f.label.style.transform,'translateX(39px)');
  const count=f.writes.length;f.ctx.alignHeaders();assert.equal(f.writes.length,count,'repeat broadcasts do not restart motion');
});
