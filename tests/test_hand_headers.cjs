const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('web/static/js/table-preview.js','utf8');
function fixture(columns,opponents=[]){
  const writes=[],reads=[];
  const label={dataset:{},style:new Proxy({},{set:(o,k,v)=>{writes.push([k,v]);o[k]=v;return true;}}),getBoundingClientRect(){reads.push({...this.style});return {left:100,width:134};}};
  const grid={children:columns.map(c=>({style:{gridColumn:String(c)}})),classList:{contains:()=>true},getBoundingClientRect:()=>({left:100})};
  const hand={querySelector:s=>s.includes('grid')?grid:label,getBoundingClientRect:()=>({left:100})};
  const ctx={hand,rail:{querySelectorAll:()=>opponents},getComputedStyle:g=>g.layout||{gridTemplateColumns:'62px 62px 62px',columnGap:'10px',paddingLeft:'3px'}};
  vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('    const headerSpans='),source.indexOf('    function sync(){')),ctx);
  return {ctx,grid,label,writes,reads};
}
function opponent(owner,columns,wide=false){
  const grid={
    layout:{gridTemplateColumns:wide?'44px 44px 44px':'44px 44px',columnGap:'6px',paddingLeft:'3px'},
    children:columns.map(column=>({style:{gridColumn:String(column)}})),
    style:{setProperty(k,v){this[k]=v;}},
    classList:{contains:key=>key==='fixed-slots'||(key==='wide-hand'&&wide)},
    getBoundingClientRect:()=>({left:0})
  };
  const label={style:{},dataset:{},getBoundingClientRect:()=>({left:0,width:94})};
  return {grid,label,dataset:{owner},querySelector:s=>s.includes('grid')?grid:label,getBoundingClientRect:()=>({left:0})};
}
test('adjacent single columns move apart under stationary opponent labels',()=>{
  const pip=opponent('1',[2]),clover=opponent('2',[1,1]);
  const {ctx}=fixture([1,2],[pip,clover]);
  ctx.alignHeaders();
  assert.equal(pip.grid.style['--column-shift'],'-25px');
  assert.equal(clover.grid.style['--column-shift'],'25px');
  assert.deepEqual(pip.label.style,{});
  assert.deepEqual(clover.label.style,{});
  assert.equal(pip.grid.children[0].style.gridColumn,'2');
  pip.grid.children.push({style:{gridColumn:'1'}});
  ctx.alignHeaders();
  assert.equal(pip.grid.style['--column-shift'],'0px');
  assert.equal(clover.grid.style['--column-shift'],'25px');
});
test('wide hands center the outer occupied columns without closing an interior gap',()=>{
  for(const [columns,shift] of [[[1,1],50],[[3],-50],[[2],0],[[1,2],25],[[2,3],-25],[[1,3],0],[[],0]]){
    const seat=opponent('1',columns,true);
    fixture([1],[seat,opponent('2',[1])]).ctx.alignHeaders();
    assert.equal(seat.grid.style['--column-shift'],shift+'px');
    assert.deepEqual(seat.grid.children.map(c=>Number(c.style.gridColumn)),columns);
  }
});
test('a lone opponent keeps the original label tracking behavior',()=>{
  const seat=opponent('1',[2]);
  fixture([1],[seat]).ctx.alignHeaders();
  assert.equal(seat.label.style.transform,'translateX(28px)');
  assert.equal(seat.grid.style['--column-shift'],undefined);
});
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
