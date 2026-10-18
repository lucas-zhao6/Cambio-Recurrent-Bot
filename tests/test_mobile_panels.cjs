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
