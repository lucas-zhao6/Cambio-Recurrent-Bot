(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let lang = new URLSearchParams(location.search).get('lang') === 'zh' ? 'zh' : 'en';
  const say = (en,zh) => lang === 'zh' ? zh : en;
  const parentOrigin = (() => { try { return new URL(document.referrer).origin; } catch { return location.origin; } })();
  const notify = (type, data={}) => parent.postMessage({type,...data},parentOrigin);
  let step=0, practice=0, mode='guide', socket, room, state, busy=false, selected=[], adding=false, starting=false, helpOpen=false;
  let motionCaption = '';
  let lastReplayPresentation = null;
  const motion = CambioEmbedMotion.create({prepareHand:s=>renderHands(s,false), card:(...args)=>card(...args), say:(...args)=>say(...args), call:updateCallNotice, caption:text=>{motionCaption=text;showMotion();}});
  const playback = new CambioPlayback.Playback({hold:1000, animate:motion.animate,
    present:(data,interactive)=>{state=data;busy=!interactive||!socket?.connected;selected=[];mode='game';helpOpen=false;render();if(!interactive)showMotion();
      if(data.replay_recording&&socket?.connected){
        const key=JSON.stringify([data.round_id,data.revision,Boolean(data.peek?.length||data.opening_cards?.length),interactive]);
        if(key!==lastReplayPresentation){lastReplayPresentation=key;send('replay_presented',{round_id:data.round_id,revision:data.revision,peek_visible:Boolean(data.peek?.length||data.opening_cards?.length),interactive});}
      }},
    busy:value=>{busy=value||!socket?.connected;if(!value){motion.clear();motionCaption='';}},
    onError:error=>console.error('Cambio playback',error)
  });
  function updateCallNotice(snapshot) {
    const visible=!!snapshot?.cambio_called && snapshot.phase!=='over';
    $('call-notice').hidden=!visible;
    if(!visible)return;
    const you=snapshot.cambio_caller==='You';
    $('call-notice-title').textContent=you?say('You called Cambio','你喊了 Cambio'):say('Belief Rollout called Cambio','Belief Rollout 喊了 Cambio');
    $('call-notice-detail').textContent=you?say('Belief Rollout gets one final turn. Then all cards are revealed.','Belief Rollout 还有最后一回合，随后翻开所有牌。'):say('You get one final turn. Then all cards are revealed.','你还有最后一回合，随后翻开所有牌。');
    reportSize();
  }
  function showMotion(){
    if(!state)return;
    $('title').textContent=say('On the table','牌桌上的动作');
    $('instruction').textContent=motionCaption;
    $('actions').replaceChildren();$('guide-extra').replaceChildren();$('help').disabled=true;
    $('status').textContent=say('Watch the move…','看看这一步…');
    document.querySelectorAll('.table button').forEach(b=>{b.disabled=true;b.classList.remove('playable');});
  }
  function guideList(items){const list=document.createElement('ul');list.className='guide-list';items.forEach(text=>{const li=document.createElement('li');li.textContent=text;list.append(li);});$('guide-extra').append(list);}
  const suits = {Hearts:'♥',Diamonds:'♦',Clubs:'♣',Spades:'♠'};
  const cardValue = (rank,suit,position) => ({rank,suit,position,known:true});
  function card(data, action, highlight=false) {
    const b=document.createElement('button'); b.type='button'; b.className='card'; b.disabled=!action;
    if (!data) { b.classList.add('empty'); b.textContent='—'; b.setAttribute('aria-label',say('Empty discard pile','空弃牌堆')); }
    else if (!data.known && !data.rank) { b.classList.add('back'); b.textContent='?'; b.setAttribute('aria-label',say('Hidden card','未知牌')); }
    else {
      b.append(CambioCardFace.create(data.rank,data.suit));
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
    const b=document.createElement('button');b.type='button';b.textContent=label;b.className=primary?'primary':'';b.disabled=disabled;b.onclick=fn;$('actions').append(b);return b;
  }
  function labels() {
    document.documentElement.lang=lang;
    $('opponent-label').textContent='Belief Rollout';
    $('you-label').textContent=say('YOU · KNOWN CARDS STAY VISIBLE','你 · 已知牌会保持可见');
    $('deck-label').textContent=say('Draw pile','摸牌堆');$('discard-label').textContent=say('Discard','弃牌堆');$('held-label').textContent=say('Your draw','刚摸的牌');
    $('help').textContent=helpOpen?say('Back to the table','返回牌桌'):say('Rules at a glance','快速查看规则');
  }
  function resetControls(){labels();$('actions').replaceChildren();$('guide-extra').replaceChildren();$('status').textContent='';$('error').textContent='';}
  function guide() {
    for(const id of ['hand','opponent'])$(id).classList.remove('fixed-slots','wide-hand','scrolling-hand');
    updateCallNotice(null);
    resetControls();$('help').hidden=true;$('held-wrap').hidden=true;
    $('step').textContent=say(`Learn by playing · ${step+1} / 5`,`边玩边学 · ${step+1} / 5`);
    $('you-label').textContent=say('YOUR CARDS · BOTTOM ROW','你的牌 · 下方这一排');
    $('opponent-label').textContent=say('OPD STUDENT · YOUR OPPONENT','OPD STUDENT · 你的对手');
    const cards=[cardValue('K','Hearts',0),cardValue(step>=2?'3':'9','Clubs',1),{position:2},{position:3}];
    let drawAction=null, target=null, targetPosition=1, discard=null, cue='', complete=true;
    const hint=text=>{const p=document.createElement('p');p.className='guide-cue';p.textContent=text;$('guide-extra').append(p);};
    $('opponent').replaceChildren(...[0,1,2,3].map(position=>card({position})));
    if(step===0){
      $('title').textContent=say('Aim for fewer points.','点数越少越好。');
      $('instruction').textContent=say('Your four cards are at the bottom; your opponent’s are at the top. A “?” means you don’t know that card yet. At the end, add up your cards—the lower total wins.','下面四张是你的牌，上面是对手的牌。“?” 表示你还不知道这张牌。游戏结束时，把各自的牌加起来，总点数低的一方获胜。');
      guideList([say('Ace (A): 1 point','A：1 分'),say('2–10: the number on the card','2–10：牌上的数字就是点数'),say('J / Q / black King (K): 10 points','J / Q / 黑 K：10 分'),say('Red King (K): −1 point—a good card to keep!','红 K：−1 分，值得留下！'),say('Joker (JKR): 0 points','Joker（JKR）：0 分')]);
      cue=say('You start knowing two cards. This widget keeps cards you’ve learned face up for you. This is a practice table—take your time.','起初你知道两张牌。在这个小桌里，看过的牌会保持翻开。不用急，这只是练习。');
    }else if(step===1){
      complete=practice===2;
      $('title').textContent=say('Try your first turn.','试着走一回合。');
      if(practice===0){
        $('instruction').textContent=say('Click the outlined deck to draw your first card.','点击有边框提示的摸牌堆，摸第一张牌。');
        drawAction=()=>{practice=1;guide();};
        cue=say('An outlined card is clickable. The discard pile beside it holds cards players throw away; you cannot draw from that pile.','有边框提示的牌可以点击。旁边的弃牌堆放着大家不要的牌，不能从那里摸牌。');
      }else if(practice===1){
        $('instruction').textContent=say('You drew a 3. It is worth less than your 9! Click your outlined 9 to replace it with the 3.','你摸到了 3，比手里的 9 点数更低！点击有边框提示的 9，用 3 换掉它。');
        $('held-wrap').hidden=false;$('held').replaceChildren(card(cardValue('3','Clubs')));
        target=()=>{practice=2;guide();};
        cue=say('Your new card is beside the piles, labeled “Your draw.” It hasn’t joined your hand yet.','新牌在牌堆旁，标着“刚摸的牌”。现在它还不属于你的手牌。');
      }else{
        cards[1]=cardValue('3','Clubs',1);discard=cardValue('9','Clubs');
        $('instruction').textContent=say('Nice: 9 out, 3 in. Your total just dropped by 6 points. Your old 9 is now face up in the discard pile.','很好，9 换成了 3，总点数少了 6 分。旧的 9 现在翻开放在弃牌堆里。');
        cue=say('In a real turn, you can replace any of your cards—even a “?”. If you don’t want the new card, choose “Discard draw” instead.','正式游戏中，你可以替换自己的任意一张牌，包括“?”。如果不想要新牌，就选“弃掉新牌”。');
      }
    }else if(step===2){
      complete=practice===2;discard=practice?cardValue('7','Hearts'):cardValue('9','Clubs');
      $('title').textContent=say('Some cards have powers.','有些牌带有技能。');
      if(practice===0){
        $('instruction').textContent=say('Imagine your next draw is a 7. Throwing away the card you just drew can unlock a power. Try “Discard the 7” below.','假设下一回合摸到了 7。弃掉刚摸的牌，有时能发动技能。试着点击下面的“弃掉这张 7”。');
        $('held-wrap').hidden=false;$('held').replaceChildren(card(cardValue('7','Hearts')));
      }else if(practice===1){
        $('instruction').textContent=say('A 7 lets you peek: look at one of your cards without moving it. Click the outlined “?” in your hand.','7 可以让你“看牌”：看一张自己的牌，不改变它的位置。点击自己手中有边框提示的“?”。');
        targetPosition=2;target=()=>{practice=2;guide();};
      }else{
        cards[2]=cardValue('2','Diamonds',2);
        $('instruction').textContent=say('It’s a 2! Now you know it is worth keeping. Only you saw this peek; Belief Rollout doesn’t get to see the card.','是 2！现在你知道它值得留下。只有你看到了这张牌，Belief Rollout 看不到。');
      }
      guideList([say('7 / 8: look at one of your cards.','7 / 8：看自己的一张牌。'),say('9 / 10: look at one of your opponent’s cards.','9 / 10：看对手的一张牌。'),say('J / Q: exchange the positions of any two cards.','J / Q：交换任意两张牌的位置。'),say('Black K: look at one of yours and one of theirs, then choose whether to exchange them.','黑 K：看一张自己的牌和一张对手的牌，再决定要不要交换。')]);
      cue=say('You never have to use a power. Only discarding your new draw offers one; replacing an old card does not.','技能都可以跳过。只有弃掉刚摸的牌才有技能；换掉旧牌不会触发技能。');
    }else if(step===3){
      complete=practice===2;cards[2]=cardValue('2','Diamonds',2);discard=cardValue('3','Hearts');
      $('title').textContent=say('A match can remove a card.','牌面相同，就能少一张牌。');
      if(practice===0){
        $('instruction').textContent=say('The top discard is a 3, and you have a known 3 too. You may throw yours away without replacing it. This is called a snap. Click your outlined 3 to select it.','弃牌堆最上面是 3，你也有一张已知的 3。你可以把它直接甩掉，不用补牌，这叫“甩牌”。先点击有边框提示的 3 来选中它。');
        target=()=>{practice=1;guide();};
        cue=say('Match the number or letter, not the suit: 3♣ matches 3♥. You may try any of your own cards; each wrong rank stays and adds one unseen penalty card.','比的是数字或字母，不是花色：3♣ 和 3♥ 可以匹配。可以尝试自己的任何牌；每张错误的牌向所有人展示后退回，并加一张未看的罚牌。');
      }else if(practice===1){
        $('instruction').textContent=say('Your 3 is selected. Now click “Snap selected” to send it to the discard pile.','你的 3 已经选中。现在点击“甩掉选中的牌”，把它放进弃牌堆。');
        cue=say('That is the same two-click action you will use in the game: select a matching card, then confirm.','正式游戏也是这两步：先选中匹配的牌，再确认甩牌。');
        target=()=>{practice=0;guide();};
      }else{
        cards.splice(1,1);discard=cardValue('3','Clubs');
        $('instruction').textContent=say('Now you have three cards instead of four—and 3 fewer points. Snapping is a useful way to shrink your hand.','现在你从四张牌变成了三张牌，总点数又少了 3 分。甩牌能帮你减少手牌。');
        cue=say('After either player discards, the game offers every player a snap opportunity. If you don’t want to snap, choose “Pass.” Snapping does not activate powers.','任何一方弃牌后，每位玩家都有甩牌机会。不想甩就选“跳过”。甩牌不会触发技能。');
      }
    }else{
      cards[2]=cardValue('2','Diamonds',2);cards.splice(1,1);discard=cardValue('3','Clubs');
      $('title').textContent=say('Decide when to end the round.','决定什么时候结束这局。');
      $('instruction').textContent=say('At the end of your turn, “Continue” keeps the game going. “Call Cambio” says: I think my total is lower. Belief Rollout then gets one final turn before both hands are revealed.','在你的回合结束时，选“继续”就接着玩。选“喊 Cambio”表示：我觉得自己的点数更低。之后 Belief Rollout 还有最后一回合，再一起翻开所有牌。');
      guideList([say('Lowest total wins. Equal totals are a draw.','总点数最低者获胜；相同则平局。'),say('Calling is a guess—you may still have hidden cards.','喊停需要判断，你可能还有未知牌。'),say('Belief Rollout can call too; then you get the final turn.','Belief Rollout 也能喊停，那时你有最后一回合。')]);
      cue=say('Ready? You’ll get a fresh hand. The prompts will guide each move, and “Rules at a glance” is always there if you forget.','准备好了吗？接下来会重新发牌。每一步都有操作提示，忘了规则也能随时点“快速查看规则”。');
    }
    hint(cue);
    cards.forEach((c,i)=>{c.position=i;});
    $('deck').replaceChildren(card({known:false},drawAction));$('discard').replaceChildren(card(discard));
    $('hand').replaceChildren(...cards.map(c=>card(c,target&&c.position===targetPosition?target:null,step===3&&practice===1&&c.position===1)));
    if(step===2&&practice===0)button(say('Discard the 7','弃掉这张 7'),()=>{practice=1;guide();},true);
    if(step===3&&practice===1)button(say('Snap selected','甩掉选中的牌'),()=>{practice=2;guide();},true);
    if(step>0)button(say('Back','上一步'),()=>{step--;practice=0;guide();});
    const nextLabels=[say('Try a turn →','试一回合 →'),say('Explore powers →','试试技能 →'),say('Learn to snap →','学习甩牌 →'),say('How to finish →','怎么结束 →'),say('Play Belief Rollout →','挑战 Belief Rollout →')];
    button(nextLabels[step],()=>{if(step===4)start();else{step++;practice=0;guide();}},complete,!complete);
    reportSize();
  }
  function send(event,data={}) {socket.emit(event,{room_code:room?.code,...data});}
  function start() {
    notify('cambio-interaction');mode='connecting';resetControls();$('title').textContent=say('Dealing your table…','正在发牌…');$('instruction').textContent=say('Just you and Belief Rollout.','只有你和 Belief Rollout。');
    if(typeof io!=='function'){fail(say('The table could not connect. Please retry.','无法连接牌桌，请重试。'));return;}
    socket=io({autoConnect:false});
    socket.on('connect',()=>{lastReplayPresentation=null;playback.reset();busy=false;room?send('join_room',{name:'You'}):send('create_room',{name:'You'});});
    socket.on('room_joined',data=>{room=data;if(data.active){mode='game';return;}if(data.players.length===1&&!adding){adding=true;send('add_player',{name:'Belief Rollout',type:'rollout_baseline'});}});
    socket.on('lobby_state',data=>{room=data;if(!data.active&&data.players.length===2&&!starting){starting=true;send('start_game');}});
    socket.on('game_started',()=>{mode='game';send('join_game');});
    socket.on('house_state',data=>playback.receive(data));
    socket.on('disconnect',()=>{playback.reset();busy=true;if(state){state={...state,peek:null,opening_cards:[]};render();}$('status').textContent=say('Connection lost. Reconnecting to your seat…','连接中断，正在重新连接你的座位…');});
    socket.on('connect_error',()=>{fail(say('Unable to connect. Retry or open the full game.','无法连接，请重试或打开完整游戏。'));});
    socket.on('error',data=>{busy=false;if(state)render();$('error').textContent=data.message;if(!state)retryButton();});
    socket.on('recovery_state',data=>{if(data.bot_error){busy=true;if(state)render();$('error').textContent=say('Belief Rollout is unavailable. This table is paused; no other bot will take its place.','Belief Rollout 暂时不可用，牌桌已暂停，不会替换为其他机器人。');}});
    socket.on('room_closed',()=>{playback.reset();room=null;state=null;adding=false;starting=false;socket.disconnect();mode='guide';step=0;practice=0;guide();});
    socket.connect();
  }
  function retryButton(){if(!$('retry')){const b=button(say('Retry','重试'),()=>{socket?.disconnect();adding=false;starting=false;start();});b.id='retry';}}
  function fail(message){$('error').textContent=message;retryButton();}
  function submit(action) {
    if(!action||busy||playback.busy||!socket.connected)return;
    busy=true;send('decision',{decision:{...action,revision:state.revision,round_id:state.round_id}});render();
  }
  function action(kind,args=[]) {return state.legal.find(a=>a.kind===kind&&JSON.stringify(a.args)===JSON.stringify(args));}
  function choose(owner,pos){
    const p=state.phase;
    if(p==='action')return submit(action('replace',[pos]));
    if(p==='peek_own'||p==='peek_other')return submit(action('peek',[owner,pos]));
    if(p==='snap'){selected=selected.includes(pos)?selected.filter(x=>x!==pos):[...selected,pos];return render();}
    if(p==='blind_swap'){
      if(!selected.length){selected=[owner,pos];return render();}
      if(selected[0]===owner&&selected[1]===pos){selected=[];return render();}
      const pair=[selected,[owner,pos]].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);return submit(action('swap',pair.flat()));
    }
    if(p==='king_target'){if(owner===state.your_index){selected=[pos];return render();}return submit(action('king_peek',[selected[0],owner,pos]));}
  }
  function selectable(owner,pos){
    if(busy||!socket?.connected||helpOpen)return false;
    const a=state.legal,p=state.phase;
    if(p==='action')return owner===state.your_index&&!!action('replace',[pos]);
    if(p==='peek_own'||p==='peek_other')return !!action('peek',[owner,pos]);
    if(p==='snap')return owner===state.your_index&&(state.snap_targets||state.own_hand.map(c=>c.position)).includes(pos);
    if(p==='blind_swap')return a.some(x=>x.kind==='swap'&&((x.args[0]===owner&&x.args[1]===pos)||(x.args[2]===owner&&x.args[3]===pos)));
    if(p==='king_target')return owner===state.your_index?a.some(x=>x.kind==='king_peek'&&x.args[0]===pos):selected.length&&!!action('king_peek',[selected[0],owner,pos]);
    return false;
  }
  function renderHands(s,interactive=true) {
    const own=s.your_index;
    const showHand=(cards,owner)=>(cards.length>4?[...cards].sort((a,b)=>{const order=[2,3,4,0,1,5];const index=p=>p<6?order.indexOf(p):p;return index(a.position)-index(b.position);}):cards).map(c=>{
      const peek=[...(s.opening_cards||[]),...(s.peek||[])].find(p=>p.owner===owner&&p.position===c.position);
      if(peek)c={...c,...peek,known:true};
      let mark=s.phase==='snap'?owner===own&&selected.includes(c.position):s.phase==='blind_swap'?selected[0]===owner&&selected[1]===c.position:s.phase==='king_target'?owner===own&&selected[0]===c.position:false;
      if(s.phase==='king_decide')mark=owner===own?c.position===s.king_targets[0]:owner===s.king_targets[1]&&c.position===s.king_targets[2];
      return card(c,interactive&&selectable(owner,c.position)?()=>choose(owner,c.position):null,mark);
    });
    $('hand').replaceChildren(...showHand(s.own_hand,own));$('opponent').replaceChildren(...showHand(s.opponents[0].cards,s.opponents[0].index));
    for(const [id,count,capacity] of [['hand',s.own_hand.length,s.hand_capacity||4],['opponent',s.opponents[0].cards.length,s.opponents[0].hand_capacity||4]]){
      $(id).classList.add('fixed-slots');
      $(id).classList.toggle('wide-hand',capacity>4);$(id).classList.toggle('scrolling-hand',capacity>6);
      $(id).tabIndex=capacity>6?0:-1;
      for(const element of $(id).children){
        const spot=Number(element.dataset.position);
        const [row,column]=spot<4?[spot<2?2:1,spot%2+1]:spot<6?[spot===4?1:2,3]:[3+Math.floor((spot-6)/3),(spot-6)%3+1];
        element.style.gridRow=String(row);element.style.gridColumn=String(column);
      }
      $(id).setAttribute('aria-label',`${count} cards${capacity>6?'. Scroll for more.':''}`);
    }
  }
  function render(){
    if(!state)return;resetControls();$('help').hidden=false;$('help').disabled=playback.busy;
    const s=state,own=s.your_index;
    updateCallNotice(s);
    renderHands(s);
    $('discard').replaceChildren(card(s.discard_top));$('deck').replaceChildren(card({known:false},action('draw')&&!busy?()=>submit(action('draw')):null));
    $('deck-label').textContent=say(`Deck · ${s.deck_count}`,`摸牌堆 · ${s.deck_count}`);
    $('held-wrap').hidden=!s.held;if(s.held)$('held').replaceChildren(card(s.held));
    $('step').textContent=s.phase==='over'?say('Round complete','本局结束'):s.cambio_called?say('Final turn','最后一回合'):say('Lowest total wins','点数最低者获胜');
    if(s.phase==='opening'){
      $('title').textContent=say('Opening peek','开局看牌');
      $('instruction').textContent=s.opening_pending?say('Remember your bottom two cards.','记住下面两张牌。'):say('Waiting for everyone to be ready…','等待所有玩家准备好…');
      if(s.opening_pending)button(say('Ready','准备好了'),()=>{if(busy||!socket.connected)return;busy=true;state={...state,opening_cards:[]};render();send('opening_ready',{round_id:s.round_id});},true,busy);
      return;
    }
    if(helpOpen){$('title').textContent=say('Rules at a glance','规则速览');$('instruction').textContent=say('Draw from the deck. Replace a card or discard your draw. Only the drawn discard can activate a power. Snap your own matching ranks; each miss reveals the card to everyone, returns it, and adds an unseen penalty card. Then choose whether to call Cambio at the end of your turn.','从摸牌堆取一张牌，换手牌或弃掉。只有弃掉刚摸的牌才能触发技能。可甩掉自己同牌面的牌；每张错误的牌向所有人展示后退回，并加一张未看的罚牌。再在回合结束时决定是否喊 Cambio。');$('guide-extra').textContent=say('7/8: peek yours · 9/10: peek theirs · J/Q: swap · black K: peek both, then optionally swap. A=1, J/Q/black K=10, red K=−1, Joker=0. Others: face value. One final opposing turn after a call.','7/8 看自己 · 9/10 看对方 · J/Q 交换 · 黑 K 看两张再决定是否交换。A=1，J/Q/黑 K=10，红 K=−1，Joker=0，其他按牌面计分。喊停后对方还有一回合。');return;}
    const instructions={
      draw:[say('Your turn.','轮到你了。'),say('Click the deck to draw a card.','点击摸牌堆取一张牌。')],
      action:[say('Keep it or discard it?','留牌，还是弃牌？'),say('Click one of your cards to replace it with your draw, or discard the drawn card.','点击自己的牌，用刚摸的牌替换；也可以弃掉刚摸的牌。')],
      peek_own:[say('Take a look.','看一张自己的牌。'),say('Click a highlighted card in your hand to reveal it.','点击自己手中亮起的牌，查看牌面。')],
      peek_other:[say('A little information.','了解对方的牌。'),say('Click a highlighted Belief Rollout card to peek.','点击 Belief Rollout 亮起的牌来查看。')],
      blind_swap:[say('Trade places.','交换位置。'),selected.length?say('Now choose the second card. Click the first again to cancel.','现在选择第二张牌。再次点击第一张可以取消。'):say('Choose any two cards to swap. Start with a highlighted card.','选择任意两张牌交换。先点一张亮起的牌。')],
      king_target:[say('Peek before you swap.','先看，再决定。'),selected.length?say('Now select an Belief Rollout card. You will see both before deciding.','再选一张 Belief Rollout 的牌。看过两张后再决定是否交换。'):say('Choose one of your cards, then one of theirs.','先选自己的一张牌，再选对方的一张。')],
      king_decide:[say('Make the trade?','要交换吗？'),say('Swap the selected pair or keep them where they are.','可以交换选中的两张牌，也可以保持原位。')],
      snap:[say('A match to shed?','甩掉相同牌面。'),say('Select matching ranks. Each miss is shown to everyone, returns, and adds one unseen card. You can also pass.','选择同牌面手牌。每张错误的牌向所有人展示后退回，并加一张未看的罚牌；也可以跳过。')],
      call:[say('Ready to call it?','准备喊停了吗？'),say('Call Cambio if you think your total is lowest. Belief Rollout gets one final turn. Or continue playing.','认为自己的点数最低就喊 Cambio。Belief Rollout 还有最后一回合；也可以继续游戏。')]
    };
    if(s.phase==='over'){
      $('title').textContent=s.winners.length>1?say('An even hand.','平局。'):s.winners[0]==='You'?say('You win. Nicely played.','你赢了！'):say('Belief Rollout takes this one.','这局 Belief Rollout 获胜。');
      $('instruction').textContent=say('All cards are revealed. Lowest total wins.','所有牌已翻开，点数最低者获胜。');
      s.results.forEach(r=>{const p=document.createElement('p');p.className='score';p.textContent=`${r.name==='You'?say('You','你'):'Belief Rollout'} · ${r.score}`;$('guide-extra').append(p);});
      button(say('Deal again →','再来一局 →'),()=>{busy=true;send('play_again_same',{round_id:s.round_id});render();},true,busy||!socket.connected);
      const fullGame=document.createElement('a');
      fullGame.className='full-game-link';fullGame.href='https://cambio.lucas-zhao.com/';
      fullGame.target='_blank';fullGame.rel='noopener noreferrer';
      fullGame.textContent=say('Play the full game ↗','打开完整游戏 ↗');
      const invite=document.createElement('p');invite.className='full-game-invite';
      invite.textContent=say('Invite friends, try other bots, and play at your own table.','邀请朋友，挑战其他机器人，在自己的牌桌上畅玩。');
      $('actions').append(fullGame,invite);
      return;
    }
    if(!s.legal.length){$('title').textContent=say('Across the table…','对方正在思考…');$('instruction').textContent=say('Belief Rollout is making its move. Watch for cards that change or become known.','Belief Rollout 正在行动，留意换位或变得已知的牌。');return;}
    const info=instructions[s.phase]||[say('Your move','轮到你'),say('Choose an action.','选择操作。')];$('title').textContent=info[0];$('instruction').textContent=info[1];
    const controls=[['draw','Draw','摸牌'],['discard','Discard draw','弃掉新牌'],['skip_power','Skip power','跳过技能'],['confirm_swap','Swap','交换'],['keep','Keep','保留'],['continue','Continue','继续'],['call','Call Cambio','喊 Cambio']];
    controls.forEach(([kind,en,zh])=>{const a=action(kind);if(a)button(say(en,zh),()=>submit(a),['draw','confirm_swap','continue'].includes(kind),busy);});
    if(s.phase==='snap'){
      button(say('Pass','跳过'),()=>submit(action('snap')),false,busy);
      const a={kind:'snap',args:[...selected].sort((a,b)=>a-b)};button(say('Snap selected','甩掉选中的牌'),()=>submit(a),true,busy||!selected.length);
    }
    if(busy)$('status').textContent=say('Playing your move…','正在执行…');
  }
  $('help').onclick=()=>{helpOpen=!helpOpen;render();};
  document.addEventListener('pointerdown',()=>notify('cambio-interaction'));
  document.addEventListener('keydown',()=>notify('cambio-interaction'));
  window.addEventListener('message',e=>{if(e.source!==parent||e.origin!==parentOrigin)return;if(e.data?.type==='cambio-measure'){reportedHeight=0;reportSize();return;}if(e.data?.type!=='cambio-language')return;lang=e.data.lang==='zh'?'zh':'en';mode==='guide'?guide():state?render():labels();if(playback.busy)showMotion();reportSize();});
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
  guide();notify('cambio-ready');
})();
