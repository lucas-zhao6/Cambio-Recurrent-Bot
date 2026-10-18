const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('web/static/js/table-preview.js','utf8');
const ctx={};vm.createContext(ctx);
vm.runInContext(source.slice(source.indexOf('    function idleHandShift('),source.indexOf('    function alignIdleHand(')),ctx);
const felt={left:28,width:915},style={gridTemplateColumns:'62px 62px 62px',columnGap:'10px',paddingLeft:'3px'};
test('idle centering uses occupied bounds for either single column, separated columns and overflow',()=>{
    for(const [span,expected] of [[[1,1],163],[[2,2],91],[[3,3],19],[[1,2],127],[[1,3],91]]){
        assert.equal(ctx.idleHandShift(felt,{left:288.5},style,0,span),expected);
    }
});
test('mid-animation and repeated layout reads retain the same target without feedback',()=>{
    for(const translation of [0,30.25,65.5,91]){
        assert.equal(ctx.idleHandShift(felt,{left:288.5+translation},style,translation,[2,2]),91);
    }
});
test('mobile dimensions and a nonzero table origin center the visible span exactly',()=>{
    const mobile={gridTemplateColumns:'55px 55px',columnGap:'7px',paddingLeft:'3px'};
    assert.equal(ctx.idleHandShift({left:8,width:304},{left:21},mobile,0,[2,2]),46.5);
});
