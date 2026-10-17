const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Playback,describeMove,visibleLog} = require('../web/static/js/house-playback.js');
const tick = () => new Promise(r => setTimeout(r, 10));
const snapshot = (revision, extra={}) => ({round_id:'round',revision, your_name:'You',your_index:0,opponents:[{index:1,name:'Bot'}],current_player:'Bot',log:[],...extra});

test('rapid bot snapshots play in order; duplicates never unlock inputs', async () => {
    const shown=[], steps=[], release=[];
    const p=new Playback({hold:0,present:(s,ready)=>shown.push([s.revision,ready]),busy:()=>{},animate:(a,b)=>new Promise(r=>{steps.push([a.revision,b.revision]); release.push(r);})});
    p.receive(snapshot(0)); p.receive(snapshot(1)); p.receive(snapshot(1)); p.receive(snapshot(2)); p.receive(snapshot(3));
    assert.equal(p.busy,true);
    assert.deepEqual(steps,[[0,1]]);
    assert.deepEqual(shown,[[0,true]]);
    release.shift()(); await tick();
    assert.deepEqual(shown,[[0,true],[1,false]]);
    assert.deepEqual(steps,[[0,1],[1,2]]);
    release.shift()(); await tick(); release.shift()(); await tick();
    assert.deepEqual(shown,[[0,true],[1,false],[2,false],[3,false],[3,true]]);
    assert.equal(p.busy,false);
    p.receive(snapshot(2)); assert.equal(shown.length,5);
});

test('new round cancels pending animation and never presents stale cards', async () => {
    const shown=[]; let release;
    const p=new Playback({hold:0,present:(s)=>shown.push([s.round_id,s.revision]),busy:()=>{},animate:()=>new Promise(r=>release=r)});
    p.receive(snapshot(10)); p.receive(snapshot(11)); p.receive(snapshot(12));
    const oldSignal=p.controller.signal;
    p.receive(snapshot(0,{round_id:'new'}));
    assert.equal(oldSignal.aborted,true);
    release(); await tick();
    assert.deepEqual(shown,[['round',10],['new',0]]);
    assert.equal(p.busy,false);
});

test('reconnect starts at latest state without replaying historical moves', () => {
    let animations=0;
    const p=new Playback({present:()=>{},busy:()=>{},animate:()=>animations++});
    p.receive(snapshot(0)); p.reset(); p.receive(snapshot(30,{log:['Turn 1 · Bot drew a hidden card.']}));
    assert.equal(animations,0); assert.equal(p.state.revision,30);
});

test('animation failure cannot strand the turn or drop the next snapshot',async()=>{
    let errors=0;const shown=[];
    const p=new Playback({hold:0,present:(s,ready)=>shown.push([s.revision,ready]),busy:()=>{},animate:()=>{throw Error('visual failure');},onError:()=>errors++});
    p.receive(snapshot(0));p.receive(snapshot(1));p.receive(snapshot(2));await tick();
    assert.equal(errors,2);assert.deepEqual(shown.at(-1),[2,true]);assert.equal(p.busy,false);
});

test('public moves identify exact slots; card identities never enter animation metadata',()=>{
    const before=snapshot(1);
    const cases=[
        ['Bot drew a hidden card.','draw',undefined],
        ['Bot replaced position 3, discarding 4C (no power).','replace',[[1,3]]],
        ['Bot discarded the drawn KS.','discard',undefined],
        ['Bot peeked at You (position 2).','peek',[[0,2]]],
        ['Swapped You (position 2) ↔ Bot (position 0).','swap',[[0,2],[1,0]]],
        ['Bot snapped 7H from position 1. 3 cards remain; higher positions shift down by one. No power.','snap',[[1,1]]],
        ['Bot declined the checked swap.','keep',undefined],
        ['Bot skipped the power of KS.','skip',undefined]
    ];
    for(const [line,kind,slots] of cases){
        const move=describeMove(before,snapshot(2,{log:['Turn 1 · '+line]}));
        assert.equal(move.kind,kind);assert.deepEqual(move.slots,slots);
        assert.equal('card' in move,false);assert.equal('rank' in move,false);
    }
});

test('human private draw/replacement captions use the same animation kinds',()=>{
    const before=snapshot(1,{current_player:'You'});
    const move=line=>describeMove(before,snapshot(2,{log:['Turn 1 · '+line]}));
    assert.equal(move('You drew 7H.').kind,'draw');
    assert.deepEqual(move('You put 7H in position 0, discarding QC (no power).').slots,[[0,0]]);
    assert.equal(move('You peeked at Bot (position 1): KH.').kind,'peek');
});

test('checked swap animates both selected cards without leaking private faces',()=>{
    for (const privateSuffix of ['', ': 5C']) {
        const before=snapshot(1,{current_player:'You',phase:'king_target'});
        const after=snapshot(2,{phase:'king_decide',log:[
            `Turn 1 · You peeked at You (position 2)${privateSuffix}.`,
            `Turn 1 · You peeked at Bot (position 3)${privateSuffix}.`
        ]});
        const move=describeMove(before,after);
        assert.equal(move.kind,'peek');
        assert.deepEqual(move.slots,[[0,2],[1,3]]);
        assert.equal(move.caption,'You peek at your card 2 and Bot’s card 3');
        assert.equal(JSON.stringify(move).includes('5C'),false);
    }
});

test('multi-snap retains pre-move positions, including shifted hands',()=>{
    const move=describeMove(snapshot(1),snapshot(2,{log:[
        'Turn 2 · Bot snapped 7H from position 3. 3 cards remain; higher positions shift down by one. No power.',
        'Turn 2 · Bot snapped 7C from position 0. 2 cards remain; higher positions shift down by one. No power.'
    ]}));
    assert.deepEqual(move.slots,[[1,3],[1,0]]);
});

test('snap passes are absent from legacy history for every viewer',()=>{
    const log=['Turn 1 · Bot passed the snap opportunity.',
        'Turn 1 · You passed the snap opportunity.',
        'Turn 1 · Bot snapped 2H from position 1.'];
    assert.deepEqual(visibleLog(log),[log[2]]);
    assert.equal(log.length,3);
    assert.equal(describeMove(snapshot(1,{phase:'snap'}),snapshot(2,{log:log.slice(0,2)})).kind,'silent');
});

test('passing snaps has no playback or hold, still unlocks the next decision',async()=>{
    const shown=[],steps=[];
    const p=new Playback({hold:600,present:(s,ready)=>shown.push([s,ready]),busy:()=>{},
        animate:(a,b)=>steps.push([a.revision,b.revision])});
    p.receive(snapshot(1,{phase:'snap'}));
    p.receive(snapshot(2,{phase:'call',current_player:'You',is_your_turn:true,
        log:['Turn 1 · Bot passed the snap opportunity.']}));
    assert.deepEqual(steps,[]);
    assert.equal(p.busy,false);
    assert.equal(shown.at(-1)[0].revision,2);
    assert.equal(shown.at(-1)[1],true);
    assert.deepEqual(shown.at(-1)[0].log,[]);
});

test('real snap still animates after silent passes without miscounting log entries',()=>{
    const before=snapshot(2,{phase:'snap',log:['Turn 1 · You passed the snap opportunity.']});
    const after=snapshot(3,{log:[...before.log,'Turn 1 · Bot snapped 2H from position 1.']});
    assert.deepEqual(describeMove(before,after).slots,[[1,1]]);
});

test('private snap window does not name a passer, actual snap still identifies its public actor',()=>{
    const before=snapshot(1,{phase:'snap_window',current_player:null});
    assert.equal(describeMove(before,snapshot(2,{phase:'snap_window'})).kind,'silent');
    const move=describeMove(before,snapshot(2,{log:['Turn 1 · Bot snapped 2H from position 1.']}));
    assert.deepEqual(move.slots,[[1,1]]);
    assert.equal(move.caption,'Bot snaps card 1');
});

test('initial peek holds inputs, hides faces, then drains fast updates',async()=>{
    const shown=[];
    const p=new Playback({hold:0,peekHold:35,present:(s,ready)=>shown.push([s.revision,!!s.peek?.length,ready]),busy:()=>{},animate:async()=>{}});
    p.receive(snapshot(0,{peek:[{owner:0,position:0,rank:'A'}]}));
    p.receive(snapshot(1));
    assert.deepEqual(shown,[[0,true,false]]);
    assert.equal(p.busy,true);
    await new Promise(r=>setTimeout(r,60));
    assert.deepEqual(shown,[[0,true,false],[0,false,false],[1,false,false],[1,false,true]]);
    assert.equal(p.state.peek,null);
});

test('power peek survives queued snapshots but never survives reconnect/reset',async()=>{
    const shown=[];
    const p=new Playback({hold:0,peekHold:35,present:(s,ready)=>shown.push([s.revision,!!s.peek?.length,ready]),busy:()=>{},animate:async()=>{}});
    p.receive(snapshot(0));
    p.receive(snapshot(1,{peek:[{owner:1,position:3,rank:'K'}]}));
    p.receive(snapshot(2));
    await tick();
    assert.deepEqual(shown.at(-1),[1,true,false]);
    p.reset();p.receive(snapshot(2));
    await new Promise(r=>setTimeout(r,50));
    assert.deepEqual(shown.at(-1),[2,false,true]);
    assert.equal(shown.filter(s=>s[0]===1&&s[1]).length,1);
    assert.equal(p.state.peek,undefined);
});

test('re-peeking a known card still shows a fresh brief reveal',async()=>{
    const shown=[];
    const p=new Playback({hold:0,peekHold:5,present:(s,ready)=>shown.push([s.revision,!!s.peek?.length,ready]),busy:()=>{},animate:async()=>{}});
    p.receive(snapshot(0));
    const peek=[{owner:0,position:0,rank:'A'}];
    p.receive(snapshot(1,{peek}));p.receive(snapshot(2,{peek}));
    await new Promise(r=>setTimeout(r,40));
    assert.deepEqual(shown.filter(s=>s[1]).map(s=>s[0]),[1,2]);
    assert.deepEqual(shown.at(-1),[2,false,true]);
});

test('opening peek has no timeout; Ready hides only that viewer until gate releases',async()=>{
    const shown=[],moves=[];
    const p=new Playback({hold:0,peekHold:1,present:(s,ready)=>shown.push([s,ready]),busy:()=>{},animate:async(a,b)=>moves.push(b.revision)});
    const opening=snapshot(0,{phase:'opening',opening_pending:true,opening_cards:[{owner:0,position:0,rank:'A',suit:'Hearts'}]});
    p.receive(opening);await tick();
    assert.equal(p.state.opening_cards.length,1);assert.equal(shown.length,1);assert.equal(shown[0][1],true);
    p.receive(snapshot(1,{phase:'opening',opening_pending:false,opening_cards:[]}));await tick();
    assert.equal(p.state.opening_cards.length,0);assert.deepEqual(moves,[]);
    p.reset();p.receive(snapshot(1,{phase:'opening',opening_pending:false,opening_cards:[]}));
    assert.equal(p.state.opening_cards.length,0);
});
