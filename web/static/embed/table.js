// In the room page these two identifiers come from its server-rendered template.
// The homepage receives them only after joining its private table.
let ROOM_CODE, PLAYER_ID;
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const options = new URLSearchParams(location.search);
  const standalone = document.body.classList.contains('full-guide');
  let lang = !standalone && options.get('lang') === 'zh' ? 'zh' : 'en';
  const say = (en,zh) => lang === 'zh' ? zh : en;
  const parentOrigin = (() => { try { return new URL(document.referrer).origin; } catch { return location.origin; } })();
  const notify = (type, data={}) => parent.postMessage({type,...data},parentOrigin);
  let step = 0, practice = 0, mode = 'guide', adding = false, starting = false;
  let finished = false;
  const suits = {Hearts:'♥',Diamonds:'♦',Clubs:'♣',Spades:'♠'};
  const cardValue = (rank,suit,position) => ({rank,suit,position,known:true});
  function card(data, action, highlight=false) {
    const b=document.createElement('button'); b.type='button'; b.className='card'; b.disabled=!action;
    if (!data) { b.classList.add('empty','discard-card'); b.textContent=say('Empty','空'); b.setAttribute('aria-label',say('Empty discard pile','空弃牌堆')); }
    else if (!data.known && !data.rank) { b.classList.add('back','card-back'); b.setAttribute('aria-label',say('Hidden card','未知牌')); }
    else {
      const face=CambioCardFace.create(data.rank,data.suit);
      face.classList.add('card-art');
      b.classList.add('card-face');
      b.append(face);
      if (['Hearts','Diamonds'].includes(data.suit)) b.classList.add('red');
      b.setAttribute('aria-label',`${data.rank} ${suits[data.suit] || ''}`);
    }
    if (data?.position !== undefined) {
      b.dataset.position=data.position;
      b.setAttribute('aria-label',say(`Card ${data.position+1}: `,`第 ${data.position+1} 张：`)+b.getAttribute('aria-label'));
    }
    if (action) {b.classList.add('playable');b.onclick=action;}
    if (highlight) b.classList.add('selected');
    return b;
  }
  function button(label,fn,primary=false,disabled=false) {
    const b=document.createElement('button');b.type='button';b.textContent=label;b.className=primary?'btn btn-primary primary':'btn btn-secondary';b.disabled=disabled;b.onclick=fn;$('actions').append(b);return b;
  }
  function labels() {
    document.documentElement.lang = lang;
    $('widget').classList.toggle('connecting', mode === 'connecting');
    $('widget').classList.toggle('tutorial', mode === 'guide');
    $('you-label').textContent = say('You', '你');
    $('deck-label').textContent = say('Deck', '牌堆');
    $('discard-label').textContent = say('Discard', '弃牌堆');
    $('held-label').textContent = say('Your draw', '刚摸的牌');
    if (standalone) return;
    $('help').textContent = say('Rules at a glance', '规则速览');
    liveLabels();
  }

  function rulesContent() {
    $('rules-title').textContent = say('Rules at a glance', '规则速览');
    $('rules-close').textContent = say('Back to the table', '返回牌桌');
    const visible = currentState?.keep_cards_visible === true;
    const rules = [
      [say('Lowest total wins', '点数越低越好'), visible
        ? say('You start with four cards. Cards you’ve seen stay face up this round.', '每人四张牌。本局你看过的牌会保持正面朝上。')
        : say('Remember your bottom two cards. They turn face down after Ready.', '每人四张牌。先记住下面两张，点「准备好了」后它们就会翻回去。')],
      [say('Card values', '计分'), say('Red K = −1, joker = 0, A = 1, J/Q/black K = 10. Other cards score their face value.', '红 K 计 −1 分，大小王计 0 分，A 计 1 分。2 到 10 按牌面计分，J、Q 和黑 K 都计 10 分。')],
      [say('Your turn', '轮到你时'), say('Draw a card. Use it to replace one of yours or discard it to use its power.', '摸一张牌，用它换掉一张手牌，或直接弃掉。只有弃掉刚摸的牌才能发动技能。')],
      [say('Optional powers', '特殊牌效果（可选）'), say('Peek at one of yours with a 7 or 8, or theirs with a 9 or 10. J or Q swaps two cards blind. With a black K, see one from each hand and decide whether to swap.', '7、8 看自己的一张牌，9、10 看对方的一张牌。J、Q 盲换任意两张牌。黑 K 可以先看双方各一张牌，再决定换不换。')],
      [say('Snap', '甩牌'), say('Shed cards matching the top discard’s rank. If you miss, show the card, take it back and draw an extra card face down.', '有人弃牌后，你可以甩掉手里与它同牌面的牌。每甩错一张，就要亮出这张牌再收回，并罚摸一张暗牌。')],
      [say('Call Cambio', '喊 Cambio'), say('Call at the end of your turn. Your opponent gets one last turn before scoring.', '在回合结束时喊 Cambio。对方再走一回合，随后双方亮牌，比总点数。')]
    ];
    $('rules-body').replaceChildren();
    for (const [title, text] of rules) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = title;
      dd.textContent = text;
      $('rules-body').append(dt, dd);
    }
  }
  function resetControls(){labels();$('actions').replaceChildren();$('guide-extra').replaceChildren();$('status').textContent='';$('error').textContent='';}
  function guide() {
    for(const id of ['hand','opponent'])$(id).classList.remove('fixed-slots','wide-hand','scrolling-hand');
    resetControls();$('held-wrap').hidden=true;
    $('step').textContent=say(`Tutorial · ${step+1} / 5`,`教程 · ${step+1} / 5`);
    $('you-label').textContent=say('Your cards','你的牌');
    $('opponent-label').textContent=say('Opponent','对手');
    const cards=[cardValue('K','Hearts',0),cardValue(step>=2?'3':'9','Clubs',1),{position:2},{position:3}];
    const advance = () => { practice++; guide(); };
    const complete = step === 0 || step === 4 || practice === 2;
    let drawAction = null, target = null, targetPosition = 1, discard = null;
    $('opponent').replaceChildren(...[0,1,2,3].map(position => card({position})));
    if (step === 1) {
      if (practice === 0) drawAction = advance;
      if (practice === 1) {
        $('held-wrap').hidden = false;
        $('held').replaceChildren(card(cardValue('3','Clubs')));
        target = advance;
      }
      if (complete) {
        cards[1] = cardValue('3','Clubs',1);
        discard = cardValue('9','Clubs');
      }
    } else if (step === 2) {
      discard = practice ? cardValue('7','Hearts') : cardValue('9','Clubs');
      if (practice === 0) {
        $('held-wrap').hidden = false;
        $('held').replaceChildren(card(cardValue('7','Hearts')));
      } else if (practice === 1) {
        targetPosition = 2;
        target = advance;
      } else cards[2] = cardValue('2','Diamonds',2);
    } else if (step >= 3) {
      cards[2] = cardValue('2','Diamonds',2);
      discard = cardValue('3',complete ? 'Clubs' : 'Hearts');
      if (complete) cards.splice(1,1);
      else target = practice ? () => { practice = 0; guide(); } : advance;
    }
    $('deck').replaceChildren(card({known:false},drawAction));$('discard').replaceChildren(card(discard));
    $('hand').replaceChildren(...cards.map(c=>card(c,target&&c.position===targetPosition?target:null,step===3&&practice===1&&c.position===1)));
    if(step===2&&practice===0)button(say('Discard the 7','弃掉这张 7'),()=>{practice=1;guide();},true);
    if(step===3&&practice===1)button(say('Snap selected','甩掉选中的牌'),()=>{practice=2;guide();},true);
    if(step>0)button(say('Back','上一步'),()=>{step--;practice=0;guide();});
    const nextLabels=[say('Try a turn →','试一回合 →'),say('Explore powers →','试试技能 →'),say('Learn to snap →','学习甩牌 →'),say('How to finish →','怎么结束 →'),say('Play the bot →','挑战机器人 →')];
    if (finished) nextLabels[4] = say('View results →','查看结果 →');
    else if (!standalone && currentState) nextLabels[4] = say('Resume round →','继续对局 →');
    if (complete && (step < 4 || !standalone)) {
      button(nextLabels[step], () => {
        if (step === 4) return openRound();
        step++;
        practice = 0;
        guide();
      }, true);
    }
    window.CambioTutorial(step, practice, lang);
    if (standalone) return;
    reportSize();
  }
  function setMode(next) {
    mode = next;
    $('practice').hidden = mode === 'game';
    $('live-table').hidden = mode !== 'game';
    labels();
  }

  function liveLabels() {
    $('game-deck-label').textContent = say('Deck','牌堆');
    $('game-discard-label').textContent = say('Discard','弃牌堆');
    $('round-title').textContent = say('Round results','本局结果');
    $('full-game').textContent = say('Play full game ↗','打开完整游戏 ↗');
    if ($('rules').open) rulesContent();
  }

  function connecting() {
    setMode('connecting');
    resetControls();
    $('title').textContent = say('Dealing…', '正在发牌…');
    $('instruction').textContent = say('You vs. OPD student','你对战 OPD student');
  }

  function openRound() {
    if (mode !== 'guide') return;
    step = practice = 0;
    if (currentState) {
      setMode('game');
      if (finished) renderResults(currentState);
      reportSize();
    } else if (socket.connected || socket.active) {
      connecting();
    } else {
      start();
    }
  }

  function openGuide() {
    if (mode === 'guide') return;
    $('rules').close();
    setMode('guide');
    guide();
  }

  function start() {
    notify('cambio-interaction');
    connecting();
    adding = starting = false;
    socket.connect();
  }

  function showError(message) {
    if (currentState) {
      $('table-error').textContent = message;
      return;
    }
    $('error').textContent = message;
    if (!$('retry')) button(say('Retry','重试'), () => {
      socket.disconnect();
      start();
    }).id = 'retry';
  }

  // Practice uses no room. Once seated, the same client as the multiplayer
  // table handles all decisions, moves, peeks, results and replay acknowledgements.
  function presentRound(state, interactive) {
    presentState(state, interactive);
    // Wait for the final move and score reveal before releasing this private table.
    if (!interactive || state.phase !== 'over' || finished) return;
    finished = true;
    $('rules').close();
    $('help').hidden = true;
    notify('cambio-round', {status:'complete'});
    if (mode === 'guide') guide();
    socket.emit('leave_table', {room_code:ROOM_CODE});
  }
  if (standalone) { guide(); return; }
  playback = new CambioPlayback.Playback({present:presentRound, animate:animateMove, busy:setPlaybackBusy});
  socket.on('connect', () => {
    lastReplayPresentation = lastAutoDraw = null;
    playback.reset();
    if (ROOM_CODE) socket.emit('join_room', {room_code:ROOM_CODE, name:'You'});
    else socket.emit('create_room', {name:'You'});
  });
  socket.on('room_joined', room => {
    ROOM_CODE = room.code;
    PLAYER_ID = room.your_seat;
    if (!room.active && room.players.length === 1 && !adding) {
      adding = true;
      socket.emit('add_player', {room_code:ROOM_CODE, name:'OPD student', type:'opd_student_v15'});
    }
  });
  socket.on('lobby_state', room => {
    if (!room.active && room.players.length === 2 && !starting) {
      starting = true;
      socket.emit('start_game', {room_code:ROOM_CODE});
    }
  });
  socket.on('game_started', () => socket.emit('join_game', {room_code:ROOM_CODE}));
  socket.on('house_state', state => {
    if (finished) return;
    if (!currentState) notify('cambio-round', {status:'active'});
    if (mode === 'connecting') setMode('game');
    $('table-error').textContent = '';
    playback.receive(state);
  });
  socket.on('disconnect', () => {
    if (finished) return;
    pendingSubmission = true;
    playback.reset();
    if (!currentState) return;
    presentState({...currentState, peek:null, opening_cards:[]}, false);
    showError(say('Connection lost. Reconnecting to your seat…','连接中断，正在重新连接你的座位…'));
  });
  socket.on('connect_error', () => showError(say('Unable to connect. Retry or open the full game.','无法连接，请重试或打开完整游戏。')));
  socket.on('error', data => {
    if (currentState && !playback.busy) presentState(currentState, true);
    showError(data.message);
  });
  socket.on('recovery_state', data => {
    if (!data.bot_error) return;
    pendingSubmission = true;
    setPlaybackBusy(true);
    showError(say('OPD student is unavailable. This table is paused.','OPD student 暂时不可用，牌桌已暂停。'));
  });
  socket.on('room_closed', () => {
    ROOM_CODE = PLAYER_ID = null;
    if (finished) {
      socket.disconnect();
      return;
    }
    currentState = null;
    notify('cambio-round', {status:'idle'});
    socket.disconnect();
    playback.reset();
    clearCardClickHandlers();
    $('rules').close();
    step = practice = 0;
    setMode('guide');
    guide();
  });

  // A modal leaves the active hand and selection untouched.
  $('help').onclick = () => {
    rulesContent();
    $('rules').showModal();
    $('rules-body').scrollTop = 0;
  };
  window.addEventListener('message', event => {
    if (event.source !== parent || event.origin !== parentOrigin) return;
    if (event.data?.type === 'cambio-open') {
      if (event.data.view === 'round') openRound();
      if (event.data.view === 'guide') openGuide();
      return;
    }
    if (event.data?.type === 'cambio-measure') {
      reportedHeight = 0;
      reportSize();
      return;
    }
    if (event.data?.type !== 'cambio-language') return;
    const next = event.data.lang === 'zh' ? 'zh' : 'en';
    if (lang === next) return;
    lang = next;
    labels();
    if (mode === 'guide') guide();
    else if (mode === 'connecting') connecting();
    else if (finished) {
      $('turn-indicator').textContent = say('Round complete','本局结束');
      renderResults(currentState);
    } else if (currentState && !playback.busy && !pendingSubmission) presentState(currentState, true);
    reportSize();
  });
  document.addEventListener('pointerdown',()=>notify('cambio-interaction'));
  document.addEventListener('keydown',()=>notify('cambio-interaction'));
  let sizeFrame = 0, reportedHeight = 0;
  function reportSize() {
    clearTimeout(sizeFrame);
    sizeFrame = setTimeout(() => {
      const height = Math.ceil($('widget').getBoundingClientRect().height + 2);
      if (height !== reportedHeight) { reportedHeight = height; notify('cambio-resize', {height}); }
    });
  }
  const widgetResizeObserver = new ResizeObserver(reportSize);
  widgetResizeObserver.observe($('widget'));
  window.addEventListener('resize', reportSize);
  reportSize();
  if (options.get('play') === '1') start();
  else guide();
  notify('cambio-ready');
})();
