const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const sources = ['js/house.js', 'js/tutorial.js', 'embed/table.js'].map(file => fs.readFileSync('web/static/'+file,'utf8'));

function fixture(search) {
  const nodes = new Map(), sent = [], handlers = {}, events = {}, posts = [];
  function element() {
    return {
      children: [], style: {}, dataset: {}, classList: {add(){}, remove(){}, toggle(){}},
      get firstChild() { return this.children[0]; },
      set innerHTML(html) { this.html = html; this.children = []; },
      appendChild(child) { this.children.push(child); },
      addEventListener(type, callback) { this['on'+type] = callback; },
      removeEventListener(type) { delete this['on'+type]; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this[name] = value; },
      getAttribute(name) { return this[name]; },
      showModal() { this.open = true; }, close() { this.open = false; }
    };
  }
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const socket = {
    connected: false,
    on(name, fn) { handlers[name] = fn; },
    emit(name, data) { sent.push({name, data}); },
    connect() { this.connected=true; handlers.connect(); },
    disconnect() { this.connected=false; handlers.disconnect(); }
  };
  const context = {
    document: {
      body:{classList:{contains:cls=>cls==='embed-arcade'}},
      getElementById:id=>id === "solo" ? null : get(id), createElement:element, documentElement:{}, addEventListener(){},
      querySelectorAll:sel=>sel==='#your-hand .card' ? get('your-hand').children : [],
      querySelector:sel=>get('your-hand').children.find(c=>sel.includes('data-position="'+c.dataset.position+'"'))
    },
    location:{search,origin:'http://localhost'}, URLSearchParams,
    parent:{postMessage(data){posts.push(data);}}, window:{addEventListener(name,fn){events[name]=fn;},CambioDeck:{url:rank=>rank+'.webp'}},
    ResizeObserver: class { observe(){} }, setTimeout(){}, clearTimeout(){},
    io:options=>{assert.equal(options.autoConnect,false);return socket;},
    CambioPlayback:{Playback:class {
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
  return {get, sent, handlers, open, posts};
}

function finishTutorial({get, sent}) {
  const next = () => get('actions').children.at(-1).onclick();
  const playCard = () => get('hand').children.find(card => !card.disabled).onclick();
  assert.match(get('step').textContent, /1 \/ 5/);
  next();
  get('deck').children[0].onclick();
  playCard();
  next();
  get('actions').children[0].onclick(); // Discard the 7
  playCard();
  next();
  playCard();
  get('actions').children[0].onclick(); // Snap selected
  next();
  assert.match(get('step').textContent, /5 \/ 5/);
  assert.match(get('actions').children.at(-1).textContent, /Play the bot/);
  assert.equal(sent.length, 0);
  next();
}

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
  assert.equal(get('deck').firstChild['aria-label'], '从牌堆摸牌');
  get('deck').firstChild.onclick();
  assert.equal(get('held-wrap').hidden, false);
  assert.match(get('instruction').textContent, /你摸到了 3/);
  assert.equal(sent.length, 0);
});
