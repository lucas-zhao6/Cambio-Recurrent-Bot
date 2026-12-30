const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('web/static/js/table-preview.js','utf8');
function fixture(kind='rules'){
    const rules={open:true},log={},stored=[];
    const context={rules,sheetContent:kind==='rules'?rules:log,storage:{append:node=>stored.push(node)},dialog:{open:true,close(){this.open=false;}}};
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    function restoreSheetContent('),source.indexOf('    function openSheet(')),context);
    return {context,rules,log,stored};
}
test('closing mobile Rules collapses the shared details before it returns to desktop',()=>{
    const {context,rules,stored}=fixture();context.closeSheet();
    assert.equal(context.dialog.open,false);assert.equal(rules.open,false);
    assert.equal(context.sheetContent,null);assert.deepEqual(stored,[rules]);
    context.restoreSheetContent();assert.equal(stored.length,1);
});
test('native dialog dismissal restores Rules using the same cleanup',()=>{
    const {context,rules,stored}=fixture();context.dialog.open=false;context.restoreSheetContent();
    assert.equal(rules.open,false);assert.equal(context.sheetContent,null);assert.deepEqual(stored,[rules]);
});
test('closing Activity does not change an unrelated reference section',()=>{
    const {context,rules,log,stored}=fixture('activity');context.closeSheet();
    assert.equal(rules.open,true);assert.deepEqual(stored,[log]);
});

function opponentRail(){
    const handlers={};
    const rail={clientWidth:350,scrollWidth:590,scrollLeft:0,addEventListener(type,fn){handlers[type]=fn;}};
    const context={rail,mobile:true,following:true,followEpoch:0,sync(){}};
    vm.runInNewContext(source.slice(source.indexOf('    function browseOpponents('),source.indexOf('    async function followOwners(')),context);
    const send=(type,event={})=>handlers[type]?.(event);
    const touch=(type,clientX,clientY)=>send(type,{touches:[{clientX,clientY}]});
    return {context,rail,send,touch};
}
test('targeting a card, focus and vertical hand scrolling keep Follow play on',()=>{
    const {context,send,touch}=opponentRail();
    send('pointerdown');touch('touchstart',120,120);touch('touchmove',115,122);
    send('touchend');send('focusin');send('click');
    for(const key of ['Tab',' ','Enter'])send('keydown',{key});
    touch('touchstart',120,120);touch('touchmove',100,65);send('touchend');
    send('wheel',{deltaX:3,deltaY:30});
    assert.equal(context.following,true);assert.equal(context.followEpoch,0);
});
test('only a sideways gesture toward more seats interrupts automatic tracking',()=>{
    const {context,rail,touch,send}=opponentRail();
    touch('touchstart',90,120);touch('touchmove',150,120);send('touchend');
    touch('touchstart',150,120);send('touchcancel');touch('touchmove',40,120);
    assert.equal(context.following,true);
    touch('touchstart',150,120);rail.scrollLeft=240;touch('touchmove',60,125);
    assert.equal(context.following,false);assert.equal(context.followEpoch,1);
    send('touchend');context.following=true;
    touch('touchstart',50,120);touch('touchmove',100,120);
    assert.equal(context.following,false);assert.equal(context.followEpoch,2);
});
test('sideways trackpad scrolling pauses only on a scrollable mobile rail',()=>{
    const {context,rail,send}=opponentRail();
    const scroll=()=>send('wheel',{deltaX:50,deltaY:3});
    context.mobile=false;scroll();context.mobile=true;
    rail.scrollWidth=rail.clientWidth;scroll();assert.equal(context.following,true);
    rail.scrollWidth=590;scroll();assert.equal(context.following,false);
});
