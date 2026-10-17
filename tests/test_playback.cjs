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
        assert.equal(move.caption,'You peek at your card and Bot’s card');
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
    assert.equal(move.caption,'Bot snaps 1 card');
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

test('legacy snap metadata retains successful slots and penalty counts',()=>{
    const before=snapshot(1,{current_player:null,phase:'snap_window'});
    const move=describeMove(before,snapshot(2,{log:[
        'Turn 1 · Bot snapped 3H from position 2. 3 cards remain; higher positions shift down by one. No power.',
        'Turn 1 · Bot missed a snap at position 1; the card stays in hand.',
        'Turn 1 · Bot received a face-down penalty card at position 3.'
    ]}));
    assert.equal(move.kind,'snap');assert.deepEqual(move.slots,[[1,2]]);
    assert.deepEqual(move.penalties,[3]);assert.match(move.caption,/\+1 face-down penalty card/);
    assert.doesNotMatch(JSON.stringify(move),/3H/);
});

test('legacy penalty logs remain visible without inventing an unrecorded reveal',()=>{
    const before=snapshot(1,{current_player:null,phase:'snap_window'});
    const move=describeMove(before,snapshot(2,{log:[
        'Turn 1 · Bot missed a snap at position 11; the card stays in hand.',
        'Turn 1 · Bot received a face-down penalty card at position 12.'
    ]}));
    assert.equal(move.kind,'penalty');assert.deepEqual(move.slots,[]);
    assert.deepEqual(move.penalties,[12]);assert.equal(move.actor,1);
});

test('public snap metadata drives original-position attempts exactly once',()=>{
    const event={id:8,player:1,target_rank:'2',attempts:[{position:3,correct:false,card:{rank:'6',suit:'Clubs'},penalty_position:4}]};
    const before=snapshot(1,{phase:'snap_window',snap_event:null});
    const after=snapshot(2,{snap_event:event});
    const move=describeMove(before,after);
    assert.equal(move.kind,'snap_attempts');assert.deepEqual(move.attempts,event.attempts);
    assert.equal(move.targetRank,'2');
    assert.notEqual(describeMove(after,snapshot(3,{snap_event:event})).kind,'snap_attempts');
    let animations=0;const p=new Playback({present:()=>{},busy:()=>{},animate:()=>animations++});
    p.receive(after);assert.equal(animations,0);assert.deepEqual(p.state.snap_event,event);
});

test('attempts and unseen penalties finish sequentially, never in parallel',async()=>{
    const {playSnapAttempts}=require('../web/static/js/house-playback.js');
    const order=[],release=[];const signal=new AbortController().signal;
    const pending=playSnapAttempts([{position:0,penalty_position:4},{position:2,penalty_position:null}],{
      attempt:a=>{order.push(`attempt ${a.position}`);return new Promise(r=>release.push(r));},
      penalty:a=>{order.push(`penalty ${a.position}`);return new Promise(r=>release.push(r));}
    },signal);
    assert.deepEqual(order,['attempt 0']);release.shift()();await tick();
    assert.deepEqual(order,['attempt 0','attempt 2']);release.shift()();await tick();
    assert.deepEqual(order,['attempt 0','attempt 2','penalty 0']);release.shift()();await pending;
});

test('reconnect cancels an in-flight attempt before its penalty or next attempt',async()=>{
    const {playSnapAttempts}=require('../web/static/js/house-playback.js');
    const control=new AbortController();let release;const order=[];
    const pending=playSnapAttempts([{position:0,penalty_position:4},{position:1,penalty_position:5}],{
      attempt:a=>{order.push(a.position);return new Promise(r=>release=r);},penalty:()=>order.push('penalty')
    },control.signal);
    control.abort();release();await pending;assert.deepEqual(order,[0]);
});

test('fast following snapshots wait for all public snap attempts',async()=>{
    let release;const shown=[];
    const p=new Playback({hold:0,present:s=>shown.push(s.revision),busy:()=>{},animate:(a,b)=>b.snap_event?.id===3?new Promise(r=>release=r):Promise.resolve()});
    p.receive(snapshot(0));p.receive(snapshot(1,{snap_event:{id:3,player:0,target_rank:'2',attempts:[{position:0,correct:false,penalty_position:4}]}}));
    p.receive(snapshot(2));assert.deepEqual(shown,[0]);release();await tick();await tick();
    assert.equal(p.state.revision,2);assert.equal(p.busy,false);
});

test('final hand reservation happens once after all attempts and before any penalties',async()=>{
    const {playSnapAttempts}=require('../web/static/js/house-playback.js');
    const order=[];
    await playSnapAttempts([{position:0,penalty_position:5},{position:1,penalty_position:6}],{
        attempt:async a=>order.push(`return ${a.position}`),
        preparePenalties:async()=>order.push('reserve 5,6'),
        penalty:async a=>order.push(`land ${a.penalty_position}`)
    },new AbortController().signal);
    assert.deepEqual(order,['return 0','return 1','reserve 5,6','land 5','land 6']);
});

test('penalty tracks resized/scrolled slot, reveals it only at landing and cleans up on abort',async()=>{
    const fs=require('node:fs'),vm=require('node:vm');
    for(const path of ['web/static/js/house-playback.js','web/static/embed/playback.js']){
        let next=0;const frames=new Map();
        const ctx={module:{exports:{}},requestAnimationFrame:f=>{frames.set(++next,f);return next;},cancelAnimationFrame:id=>frames.delete(id)};
        vm.createContext(ctx);vm.runInContext(fs.readFileSync(path,'utf8'),ctx);
        const frame=now=>{const entries=[...frames.values()];frames.clear();entries.forEach(f=>f(now));};
        let box={left:100,top:200,width:60,height:80},hidden=true,removed=false;
        const source={getBoundingClientRect:()=>({left:10,top:20,width:40,height:50})};
        const target={dataset:{position:'6'},getBoundingClientRect:()=>box,classList:{remove:()=>hidden=false}};
        const ghost={dataset:{},style:{},remove:()=>removed=true};
        let controller=new AbortController();
        const options={source,target,createGhost:()=>ghost,duration:450};
        let flight=ctx.module.exports.landPenalty(options,controller.signal);
        frame(0);frame(150);assert.equal(hidden,true);assert.equal(removed,false);
        box={left:200,top:300,width:55,height:73};frame(300);frame(450);await flight;
        assert.deepEqual(ghost.style,{left:'200px',top:'300px',width:'55px',height:'73px',opacity:'1'});
        assert.equal(hidden,false);assert.equal(removed,true);assert.equal(frames.size,0);
        hidden=true;removed=false;controller=new AbortController();
        flight=ctx.module.exports.landPenalty(options,controller.signal);frame(0);controller.abort();await flight;
        assert.equal(hidden,true);assert.equal(removed,true);assert.equal(frames.size,0);
        hidden=true;removed=false;controller=new AbortController();
        flight=ctx.module.exports.landPenalty({...options,reduced:true},controller.signal);frame(0);
        assert.equal(ghost.style.left,'200px');assert.equal(hidden,true);frame(450);await flight;
        assert.equal(hidden,false);assert.equal(removed,true);
    }
});

test('survivor mapping preserves original identity through shrink, grow and mixed snaps',()=>{
    const {survivorSlots}=require('../web/static/js/house-playback.js');
    for(const length of [4,5,6,7,12,49])for(const removed of [[],[0],[2],[0,2],[1,3]]){
        const tokens=Array.from({length},(_,i)=>`private-test-card-${i}`);
        const survivors=tokens.filter((_,i)=>!removed.includes(i));
        const slots=survivorSlots(length,removed);
        assert.deepEqual(slots.map(s=>tokens[s.from]),survivors);
        assert.deepEqual(slots.map(s=>s.to),survivors.map((_,i)=>i));
        assert.doesNotMatch(JSON.stringify(slots),/private-test-card/);
    }
});

test('successful-only and mixed snaps await hand slides before penalties or unlocking',async()=>{
    const {playSnapAttempts}=require('../web/static/js/house-playback.js');
    for(const penalty of [null,3]){
        const order=[];let release;
        const pending=playSnapAttempts([{position:0,correct:true,penalty_position:null},{position:1,correct:false,penalty_position:penalty}],{
            attempt:async a=>order.push(`attempt ${a.position}`),
            rearrange:()=>{order.push('slide');return new Promise(r=>release=r);},
            penalty:async()=>order.push('penalty')
        },new AbortController().signal).then(()=>order.push('done'));
        await tick();assert.deepEqual(order,['attempt 0','attempt 1','slide']);
        release();await pending;
        assert.deepEqual(order,penalty===null?['attempt 0','attempt 1','slide','done']:['attempt 0','attempt 1','slide','penalty','done']);
    }
});

test('survivor slides start at old slots, interpolate, track changing targets, clip and cancel safely',async()=>{
    const fs=require('node:fs'),vm=require('node:vm');
    let next=0;const frames=new Map();
    const ctx={module:{exports:{}},requestAnimationFrame:f=>{frames.set(++next,f);return next;},cancelAnimationFrame:id=>frames.delete(id)};
    vm.createContext(ctx);vm.runInContext(fs.readFileSync('web/static/js/house-playback.js','utf8'),ctx);
    const frame=now=>{const entries=[...frames.values()];frames.clear();entries.forEach(f=>f(now));};
    let box={left:200,top:200,width:60,height:80},hidden=true,removed=false;
    const target={getBoundingClientRect:()=>box,classList:{remove:()=>hidden=false}};
    const ghost={style:{},remove:()=>removed=true};
    const entry={from:{left:0,top:0,width:60,height:80},target,ghost,clipFrom:{left:0,top:20,width:100,height:100},clipTarget:()=>({left:100,top:100,width:200,height:200})};
    let control=new AbortController();
    let slide=ctx.module.exports.slideSlots([entry],control.signal);
    assert.equal(ghost.style.left,'0px');assert.equal(ghost.style.clipPath,'inset(20px 0px 0px 0px)');
    frame(0);frame(400);
    assert.ok(parseFloat(ghost.style.left)>0&&parseFloat(ghost.style.left)<200);
    assert.equal(hidden,true);assert.equal(removed,false);
    box={left:300,top:250,width:55,height:73};frame(800);frame(1200);await slide;
    assert.equal(ghost.style.left,'300px');assert.equal(ghost.style.top,'250px');
    assert.equal(hidden,false);assert.equal(removed,true);assert.equal(frames.size,0);
    hidden=true;removed=false;control=new AbortController();
    slide=ctx.module.exports.slideSlots([entry],control.signal);frame(0);control.abort();await slide;
    assert.equal(hidden,false);assert.equal(removed,true);assert.equal(frames.size,0);
    hidden=true;removed=false;
    entry.from={...box};
    await ctx.module.exports.slideSlots([entry],new AbortController().signal,{skipStationary:true});
    assert.equal(hidden,false);assert.equal(removed,true);assert.equal(frames.size,0);
    hidden=true;removed=false;
    await ctx.module.exports.slideSlots([entry],new AbortController().signal,{reduced:true});
    assert.equal(hidden,false);assert.equal(removed,true);assert.equal(frames.size,0);
});

test('overflow reveal scrolls smoothly, waits for settling, and respects cancellation/reduced motion',async()=>{
    const fs=require('node:fs'),vm=require('node:vm');
    let next=0;const frames=new Map(),calls=[];
    const ctx={module:{exports:{}},requestAnimationFrame:f=>{frames.set(++next,f);return next;},cancelAnimationFrame:id=>frames.delete(id)};
    vm.createContext(ctx);vm.runInContext(fs.readFileSync('web/static/js/house-playback.js','utf8'),ctx);
    const frame=now=>{const pending=[...frames.values()];frames.clear();pending.forEach(f=>f(now));};
    let top=400,done=false;const target={scrollIntoView:o=>calls.push(o.behavior),getBoundingClientRect:()=>({left:0,top})};
    let control=new AbortController();
    let reveal=ctx.module.exports.revealSlot(target,control.signal).then(()=>done=true);
    frame(0);top=300;frame(100);top=200;frame(200);frame(300);assert.equal(done,false);
    frame(350);await reveal;assert.equal(done,true);assert.deepEqual(calls,['smooth']);
    assert.equal(frames.size,0);
    control=new AbortController();reveal=ctx.module.exports.revealSlot(target,control.signal);frame(0);control.abort();await reveal;
    assert.equal(frames.size,0);
    await ctx.module.exports.revealSlot(target,new AbortController().signal,{reduced:true});
    assert.equal(calls.at(-1),'instant');assert.equal(frames.size,0);
});
