const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const sources = ['js/card-motion.js', 'js/house.js', 'js/tutorial.js', 'embed/table.js'].map(file => fs.readFileSync('web/static/'+file,'utf8'));

function fixture(search, reduced = true, pathname = '/embed') {
  const nodes = new Map(), sent = [], handlers = {}, events = {}, posts = [], redirects = [];
  const animations = [];
  function element() {
    return {
      children: [], style: {}, dataset: {}, classList: {add(){}, remove(){}, toggle(){}},
      get firstChild() { return this.children[0]; },
      get firstElementChild() { return this.children[0]; },
      getBoundingClientRect() { return {left: 10, top: 20, right: 50, width: 40, height: 56}; },
      remove() { this.removed = true; },
      animate(frames, options) {
        let finish;
        const finished = new Promise(resolve => { finish = resolve; });
        const animation = {finished, finish, frames, options, el:this, cancel:finish};
        animations.push(animation);
        return animation;
      },
      set innerHTML(html) { this.html = html; this.children = []; },
      appendChild(child) { this.children.push(child); },
      addEventListener(type, callback) { this['on'+type] = callback; },
      removeEventListener(type) { delete this['on'+type]; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this[name] = value; },
      removeAttribute(name) { delete this[name]; },
      focus() { this.focused = true; },
      getAttribute(name) { return this[name]; },
      showModal() { this.open = true; }, close() { this.open = false; }
    };
  }
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  get('full-game').target = '_blank';
  const socket = {
    connected: false,
    on(name, fn) { handlers[name] = fn; },
    emit(name, data) { sent.push({name, data}); },
    connect() { this.connected=true; handlers.connect(); },
    disconnect() { this.connected=false; handlers.disconnect(); }
  };
  const context = {
    document: {
      hasFocus:()=>false,
      body:{...element(),classList:{add(){},contains:cls=>cls==='embed-arcade'}},
      getElementById:id=>id === "try-round" ? null : get(id), createElement:element, documentElement:{}, addEventListener(){},
      querySelectorAll:sel=>sel==='#your-hand .card' ? get('your-hand').children : [],
      querySelector:sel=>get('your-hand').children.find(c=>sel.includes('data-position="'+c.dataset.position+'"'))
    },
    location:{search,pathname,origin:'http://localhost',replace:url=>redirects.push(url)}, URLSearchParams, AbortController,
    matchMedia:()=>({matches:reduced}), innerWidth:640,
    parent:{postMessage(data){posts.push(data);}}, window:{addEventListener(name,fn){events[name]=fn;},CambioDeck:{url:rank=>rank+'.webp'}},
    ResizeObserver: class { observe(){} }, setTimeout(){}, clearTimeout(){},
    io:options=>{assert.equal(options.autoConnect,false);return socket;},
    CambioPlayback:{pause:async()=>{}, Playback:class {
      constructor({present}) { this.receive = state => present(state, true); }
      reset(){}
    }},
    CambioPlayers:{label:element, wins:()=> '0 wins'}, CambioCardFace:{create:element}
  };
  vm.createContext(context);
  for (const source of sources) vm.runInContext(source, context);
  function open(view, origin=context.location.origin) {
    events.message({source:context.parent,origin,data:{type:'cambio-open',view}});
  }
  return {get, sent, handlers, open, posts, animations, redirects};
}

function finishTutorial({get, sent}) {
  const next = () => get('actions').children.at(-1).onclick();
  const playCard = () => get('hand').children.find(card => !card.disabled).onclick();
  assert.match(get('step').textContent, /1 \/ 5/);
  next();
  assert.equal(get('deck').firstChild.disabled,true);
  assert.equal(get('held').firstChild['aria-label'],'3 ♣');
  playCard();
  assert.equal(get('hand').children[1]['aria-label'],'Card 2: 3 ♣');
  assert.equal(get('discard').firstChild['aria-label'],'9 ♣');
  next();
  assert.equal(get('held').firstChild['aria-label'],'7 ♥');
  get('actions').children[0].onclick(); // Discard the 7
  playCard();
  assert.equal(get('hand').children[2]['aria-label'],'Card 3: 2 ♦');
  next();
  assert.equal(get('discard').firstChild['aria-label'],'3 ♥');
  assert.equal(get('actions').firstChild.disabled,true);
  playCard();
  assert.equal(get('actions').firstChild.textContent,'Snap 1 card');
  playCard(); // Deselect
  assert.equal(get('actions').firstChild.disabled,true);
  playCard();
  get('actions').firstChild.onclick();
  assert.equal(get('discard').firstChild['aria-label'],'3 ♣');
  assert.deepEqual(Array.from(get('hand').children, c=>c.dataset.position),[0,2,3]);
  next();
  assert.match(get('step').textContent, /5 \/ 5/);
  assert.equal(get('actions').firstChild.textContent,'Call Cambio');
  get('actions').firstChild.onclick();
  assert.match(get('actions').children.at(-1).textContent, /Try one round/);
  assert.equal(sent.length, 0);
  next();
}

test('automatic draws and practice moves use the live flights and wait for landing', async () => {
  const {get,animations,sent} = fixture('?lang=en',false);
  const settle = async (...flights) => {
    for (const flight of flights) flight.finish();
    await new Promise(resolve => setImmediate(resolve));
    for (const flight of flights) assert.equal(flight.el.removed,true);
  };
  const play = () => get('hand').children.find(c=>!c.disabled).onclick();
  const next = () => get('actions').children.at(-1).onclick();
  assert.match(get('guide-extra').children.at(-1).textContent,/stays face up/);
  next();
  assert.equal(animations.length,1);
  assert.equal(get('practice')['aria-busy'],'true');
  assert.ok(get('hand').children.every(c=>c.disabled));
  await settle(animations[0]);
  assert.equal(get('practice')['aria-busy'],'false');
  play();
  assert.equal(animations.length,3);
  assert.equal(animations[1].el.firstChild.src,'9.webp');
  assert.equal(animations[2].el.firstChild.src,'3.webp');
  await settle(animations[1]);
  assert.equal(get('practice')['aria-busy'],'true');
  await settle(animations[2]);
  next();
  await settle(animations[3]); // Automatic 7
  get('actions').firstChild.onclick();
  await settle(animations[4]); // Discard
  play();
  assert.equal(animations[5].el.className,'motion-eye');
  await settle(animations[5]);
  get('opponent').getBoundingClientRect = () => ({left:100,top:40,width:120,right:220});
  next();
  const landing = animations[6].frames.at(-1);
  // Live play anchors the draw to the hand's center and top, even on a wide grid.
  assert.deepEqual([landing.left,landing.top,landing.width,landing.height],['196px','52px','50px','68px']);
  await settle(animations[6]); // Opponent draws unseen
  assert.deepEqual(animations[7].frames[0],landing);
  await settle(animations[7]); // Opponent discards a 3
  play();
  get('actions').firstChild.onclick();
  await settle(animations[8]); // Snap
  assert.equal(get('hand').children.length,3);
  assert.equal(get('hand').children[1]['aria-label'],'Card 3: 2 ♦');
  assert.equal(sent.length,0);
});

test('Back and switching to a live game cancel a practice draw', async () => {
  const {get,animations,open,sent} = fixture('?lang=en',false);
  get('actions').firstChild.onclick();
  get('actions').firstChild.onclick(); // Back
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(animations[0].el.removed,true);
  assert.match(get('step').textContent,/1 \/ 5/);
  assert.equal(sent.length,0);
  get('actions').firstChild.onclick();
  open('round');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(animations[1].el.removed,true);
  assert.deepEqual(sent.map(e=>e.name),['create_room']);
});

test('the practice hand waits until the last step to request a private game', () => {
  const tutorial = fixture('?lang=en');
  finishTutorial(tutorial);
  assert.deepEqual(tutorial.sent.map(event=>event.name), ['create_room']);
});

for (const visible of [false, true]) {
  test('rules preserve the opening hand with visibility ' + (visible ? 'on' : 'off'), () => {
    const tutorial = fixture('?lang=en');
    finishTutorial(tutorial);
    const {get, sent, handlers} = tutorial;
    const cards = [0,1,2,3].map(position=>({position}));
    const faces = [0,1].map(position=>({position,known:true,owner:0,rank:'J',suit:'Clubs'}));
    handlers.house_state({
      phase:'opening', opening_pending:true, round_id:4, opening_cards:faces,
      your_index:0, own_hand:visible ? [...faces,...cards.slice(2)] : cards,
      opponents:[{name:'OPD student', index:1, hand_size:4, cards}], keep_cards_visible:visible,
      legal:[], deck_count:46
    });
    const ready = get('prompt-buttons').children[0];
    assert.equal(ready.textContent, 'Ready');
    assert.equal(get('prompt-text').textContent, 'Remember your bottom two cards.');
    const facesShown = () => get('your-hand').children.filter(card=>card.className.includes('card-face')).length;
    assert.equal(facesShown(), 2);
    get('help').onclick();
    assert.equal(get('rules').open,true);
    assert.match(get('rules-body').children[1].textContent,visible ? /stay face up/ : /face down/);
    assert.equal(get('prompt-buttons').children[0],ready);
    assert.equal(facesShown(),2);
    assert.equal(sent.length,1);
    get('rules').open = false;
    ready.onclick();
    assert.equal(sent.at(-1).name,'opening_ready');
    assert.equal(sent.at(-1).data.round_id,4);
    assert.equal(facesShown(),visible ? 2 : 0);
  });
}

test('the embedded table uses the same playable snap targets, prompt and count as the room', () => {
  const table = fixture('?lang=en');
  finishTutorial(table);
  const {get, handlers, sent} = table;
  handlers.room_joined({code:'TEST',your_seat:'seat',active:true});
  const cards = [0,1,2,3].map(position=>({position,known:false}));
  handlers.house_state({
    phase:'snap', round_id:4, revision:8, is_your_turn:true,
    your_name:'You', your_index:0, own_hand:cards,
    opponents:[{name:'OPD student', index:1, hand_size:4, cards}],
    snap_targets:[1,3], legal:[{kind:'snap',args:[]},{kind:'snap',args:[1]}],deck_count:43
  });
  assert.equal(get('phase-title').textContent,'Snap');
  assert.equal(get('prompt-text').textContent,'Select matching ranks. Each miss adds a card.');
  const [skip,confirm] = get('prompt-buttons').children;
  assert.equal(skip.textContent,'Skip');
  assert.equal(confirm.disabled,true);
  const slots = get('your-hand').children.filter(c=>!c.disabled);
  assert.equal(slots.length,2);
  slots[0].onclick();
  assert.equal(confirm.textContent,'Snap 1 card');
  slots[1].onclick();
  assert.equal(confirm.textContent,'Snap 2 cards');
  confirm.onclick();
  assert.equal(sent.at(-1).name,'decision');
  assert.deepEqual([...sent.at(-1).data.decision.args],[1,3]);
});

test('a direct round skips practice, keeps its seat across the guide, and ends once', () => {
  const {get, sent, handlers, open, posts} = fixture('?lang=en&play=1');
  open('round');
  assert.deepEqual(sent.map(event=>event.name),['create_room']);
  handlers.room_joined({code:'DEMO',your_seat:'me',active:true});
  const cards=[0,1,2,3].map(position=>({position,known:false}));
  const state={
    phase:'opening',round_id:7,opening_pending:true,your_index:0,your_name:'You',
    own_hand:cards,opponents:[{name:'OPD student',index:1,hand_size:4,cards}],
    legal:[],deck_count:46
  };
  handlers.house_state(state);
  assert.equal(get('practice').hidden,true);
  open('guide');
  assert.match(get('step').textContent,/1 \/ 5/);
  open('round');
  assert.equal(get('live-table').hidden,false);
  assert.equal(sent.length,1);
  handlers.house_state({...state,phase:'over',winners:['You'],results:[]});
  assert.equal(get('help').hidden,true);
  assert.equal(get('full-game').textContent, 'Play full game ↗');
  assert.deepEqual(sent.map(event=>event.name),['create_room','leave_table']);
  assert.equal(sent.at(-1).data.room_code,'DEMO');
  handlers.room_closed();
  open('guide');
  open('round');
  assert.equal(get('live-table').hidden,false);
  assert.equal(sent.length,2);
  assert.deepEqual(posts.filter(e=>e.type==='cambio-round').map(e=>e.status), ['active','complete']);
});

test('the full-page tutorial plays once, releases its seat and exits to the lobby in this tab',()=>{
  const {get,sent,handlers,posts,redirects} = fixture('',true,'/tutorial/round');
  assert.deepEqual(sent.map(e=>e.name),['create_room']);
  handlers.room_joined({code:'DEMO',your_seat:'me',active:false,players:[{}]});
  assert.equal(sent.at(-1).data.type,'opd_student_v15');
  handlers.lobby_state({players:[{},{}]});
  handlers.lobby_state({players:[{},{}]});
  handlers.game_started();
  const result = {phase:'over',round_id:1,your_index:0,your_name:'You',own_hand:[],
    opponents:[],legal:[],deck_count:31,winners:['You'],results:[]};
  handlers.house_state(result);
  handlers.house_state(result);
  assert.deepEqual(sent.map(e=>e.name),['create_room','add_player','start_game','join_game','leave_table']);
  assert.equal(sent.at(-1).data.room_code,'DEMO');
  handlers.room_closed();
  assert.deepEqual(redirects,[]);
  assert.deepEqual(posts,[]);
  assert.equal(get('live-table').hidden,false);
  assert.equal(get('exit-round').hidden,true);
  const exit = get('full-game');
  assert.equal(exit.textContent,'Exit to lobby');
  assert.equal(exit.href,'/');
  assert.equal(exit.target,undefined);
  exit.onclick({preventDefault(){}});
  assert.deepEqual(redirects,['/']);
});

test('leaving the full-page round early closes its private table',()=>{
  const {get,sent,handlers,redirects} = fixture('',true,'/tutorial/round');
  handlers.room_joined({code:'DEMO',your_seat:'me',active:true});
  get('exit-round').onclick({preventDefault(){}});
  assert.equal(sent.at(-1).name,'leave_table');
  assert.equal(sent.at(-1).data.room_code,'DEMO');
  handlers.room_closed();
  assert.deepEqual(redirects,['/']);
});

test('only the portfolio can switch the tutorial to direct play',()=>{
  const {open,sent}=fixture('?lang=en');
  open('round','https://example.org');
  assert.equal(sent.length,0);
  open('round');
  assert.equal(sent.length,1);
  assert.equal(sent[0].name,'create_room');
});


test('direct play and the tutorial request the v1.5 student', () => {
  for (const direct of [false,true]) {
    const f=fixture(direct ? '?lang=en&play=1' : '?lang=en');
    if (!direct) finishTutorial(f);
    f.handlers.room_joined({code:'TEST',your_seat:'seat',active:false,players:[{}]});
    const added=f.sent.filter(e=>e.name==='add_player');
    assert.equal(added.length,1);
    assert.equal(added[0].data.name,'OPD student');
    assert.equal(added[0].data.type,'opd_student_v15');
  }
});


test('the portfolio tutorial shares the game lessons and keeps Chinese instructions', () => {
  const {get, sent} = fixture('?lang=zh');
  assert.equal(get('title').textContent, '点数越少越好');
  assert.equal(get('guide-extra').children[0].children.length, 10);
  get('actions').children[0].onclick();
  assert.equal(get('deck').firstChild['aria-label'], '牌堆');
  assert.equal(get('deck').firstChild.disabled, true);
  assert.equal(get('held-wrap').hidden, false);
  assert.match(get('instruction').textContent, /你摸到了 3/);
  assert.equal(sent.length, 0);
});
