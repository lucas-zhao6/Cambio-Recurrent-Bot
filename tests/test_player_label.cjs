const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ctx={document:{createElement:()=>({children:[],append(...items){this.children.push(...items);}})}};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('web/static/js/player-label.js','utf8'),ctx);
test('public win labels handle zero, singular, plural and invalid values',()=>{
  for(const [value,expected] of [[0,'0 wins'],[1,'1 win'],[12,'12 wins'],[undefined,'0 wins'],[-1,'0 wins'],['<img>','0 wins']]){
    assert.equal(ctx.CambioPlayers.wins(value),expected);
  }
});
test('player name and total are separate inline text nodes, including hostile names',()=>{
  const label=ctx.CambioPlayers.label('<img src=x onerror=alert(1)>',2);
  assert.equal(label.className,'player-name-line');
  assert.equal(label.children[0].textContent,'<img src=x onerror=alert(1)>');
  assert.equal(label.children[1].textContent,' · 2 wins');
  assert.equal(label.children[0].innerHTML,undefined);
});
