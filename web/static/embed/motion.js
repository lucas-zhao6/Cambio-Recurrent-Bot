/* Adapted from the game's card animations; only viewer-authorized snapshots. */
window.CambioEmbedMotion = {create({card,say,caption,call,prepareHand}) {
  const $=id=>document.getElementById(id);
  const duration=1800;
  const held=[];
  const slot=(s,owner,pos)=>Array.from($(owner===s.your_index?'hand':'opponent').children).find(el=>Number(el.dataset.position)===pos);
  const observed=(s,owner,pos)=>(owner===s.your_index?s.own_hand:s.opponents.find(o=>o.index===owner)?.cards)?.find(c=>c.position===pos);
  const rect=el=>el?.getBoundingClientRect();
  function origin(s,owner){
    if(owner===s.your_index&&!$('held-wrap').hidden)return rect($('held').firstElementChild);
    // A temporary drawn card sits between the opponent and the piles.
    const r=rect($(owner===s.your_index?'hand':'opponent')),c=rect($('deck').firstElementChild);
    return {left:r.left+(r.width-c.width)/2,top:owner===s.your_index?r.top-c.height-12:r.bottom+8,width:c.width,height:c.height};
  }
  function ghost(data,r){
    const el=card(data||{known:false});el.classList.add('motion-card');el.setAttribute('aria-hidden','true');el.tabIndex=-1;
    Object.assign(el.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});document.body.append(el);return el;
  }
  async function animate(el,frames,ms,signal){
    if(signal.aborted)return;
    const animation=el.animate(frames,{duration:ms,easing:'cubic-bezier(.3,.05,.2,1)',fill:'forwards'});
    const cancel=()=>animation.cancel();signal.addEventListener('abort',cancel,{once:true});
    try{await animation.finished;}catch{}finally{signal.removeEventListener('abort',cancel);}
  }
  async function fly(data,from,to,signal,bend=0,ms=duration){
    if(!from||!to||signal.aborted)return;
    const el=ghost(data,from),dx=to.left-from.left,dy=to.top-from.top;
    const frames=matchMedia('(prefers-reduced-motion:reduce)').matches?[{opacity:0},{opacity:1},{opacity:0}]:[
      {transform:'translate(0,0)'},{transform:`translate(${dx/2+bend}px,${dy/2-18}px) rotate(${bend?7:-5}deg)`,offset:.5},
      {transform:`translate(${dx}px,${dy}px) scale(${to.width/from.width},${to.height/from.height})`}];
    try{await animate(el,frames,ms,signal);}finally{el.remove();}
  }
  function clear(){held.splice(0).forEach(el=>el.remove());document.querySelectorAll('.motion-card,.motion-eye').forEach(el=>el.remove());}
  function describe(move,before,after){
    const actor=move.actor??move.slots?.[0]?.[0];
    const who=actor===before.your_index?say('You','你'):say('Belief Rollout','Belief Rollout');
    const cards=(move.slots||[]).map(([owner,pos])=>owner===before.your_index?say(`your card ${pos+1}`,`你的第 ${pos+1} 张牌`):say(`Belief Rollout’s card ${pos+1}`,`Belief Rollout 的第 ${pos+1} 张牌`));
    const verb=(en,zh)=>say(`${who} ${en}${actor===before.your_index?'':'s'}`,`${who}${zh}`);
    switch(move.kind){
      case 'draw':return say(`${verb('draw','摸')} a card.`,`${who}摸了一张牌。`);
      case 'discard':return say(`${verb('discard','弃掉')} the drawn card.`,`${who}弃掉了刚摸的牌。`);
      case 'replace':return say(`${verb('replace','替换')} card ${move.slots[0][1]+1}.`,`${who}替换了第 ${move.slots[0][1]+1} 张牌。`);
      case 'swap':return say(`Swap ${cards.join(' ↔ ')}.`,`交换${cards.join(' ↔ ')}。`);
      case 'penalty':return say(`${who} receives ${move.penalties.length} face-down penalty cards.`,`${who}获得${move.penalties.length}张未看的罚牌。`);
      case 'snap':return say(`${who} ${actor===before.your_index?'snap':'snaps'} ${cards.join(', ')}.${move.penalties.length ? ` +${move.penalties.length} face-down penalty cards.` : ''}`,`${who}甩掉了${cards.join('、')}。${move.penalties.length ? `获得${move.penalties.length}张未看的罚牌。` : ''}`);
      case 'peek':return say(`${verb('peek','查看')} at ${cards.join(' and ')}.`,`${who}查看了${cards.join('和')}。`);
      case 'call':return say(`${after.cambio_caller==='You'?'You call':'Belief Rollout calls'} Cambio. One final turn.`,`${after.cambio_caller==='You'?'你':'Belief Rollout'}喊了 Cambio，还剩最后一回合。`);
      case 'keep':return say('The selected cards stay where they are.','保留两张牌的原位置。');
      case 'skip':return say('The card power is skipped.','跳过这张牌的技能。');
      default:return say('The turn moves on.','继续下一步。');
    }
  }
  async function animateMove(before,after,signal){
    const move=CambioPlayback.describeMove(before,after);
    const fromHeld=owner=>origin(before,owner);
    clear();caption(describe(move,before,after));
    if(after.revision!==before.revision+1){caption(say('Catching up with the table…','正在同步牌桌…'));await CambioPlayback.pause(1000,signal);return;}
    let snapTop=null;
    const sources=[],hide=el=>{if(el){el.classList.add('motion-source');sources.push(el);}};
    const deck=rect($('deck').firstElementChild),discard=rect($('discard').firstElementChild);
    try{
      if(move.kind==='draw'){
        const data=move.actor===before.your_index?after.held:null,target=fromHeld(move.actor);
        await fly(data,deck,target,signal);
        if(!signal.aborted&&move.actor!==before.your_index){const el=ghost(data,target);held.push(el);}
      }else if(move.kind==='discard'){
        hide(move.actor===before.your_index?$('held').firstElementChild:null);
        await fly(after.discard_top,fromHeld(move.actor),discard,signal);
      }else if(move.kind==='replace'){
        const [owner,pos]=move.slots[0],el=slot(before,owner,pos),target=rect(el);hide(el);if(owner===before.your_index)hide($('held').firstElementChild);
        await Promise.all([fly(after.discard_top,target,discard,signal,-24),fly(owner===before.your_index?before.held:null,fromHeld(owner),target,signal,24)]);
      }else if(move.kind==='swap'){
        const [a,b]=move.slots,ea=slot(before,...a),eb=slot(before,...b),ra=rect(ea),rb=rect(eb);hide(ea);hide(eb);
        await Promise.all([fly(observed(before,...a),ra,rb,signal,-26),fly(observed(before,...b),rb,ra,signal,26)]);
      }else if(move.kind==='snap_attempts'){
        await CambioPlayback.playSnapAttempts(move.attempts,{
          attempt:async attempt=>{
            const el=slot(before,move.actor,attempt.position);
            await CambioPlayback.revealSlot(el,signal,{reduced:matchMedia('(prefers-reduced-motion:reduce)').matches});
            if(signal.aborted)return;
            const from=rect(el)||fromHeld(move.actor),attemptDiscard=rect($('discard').firstElementChild);hide(el);
            if(snapTop)Object.assign(snapTop.style,{left:attemptDiscard.left+'px',top:attemptDiscard.top+'px'});
            await fly(observed(before,move.actor,attempt.position),from,attemptDiscard,signal,0,550);
            if(signal.aborted)return;
            const face=ghost({...attempt.card,known:true},attemptDiscard);
            try{
              caption(say(`${attempt.card.rank} ${attempt.correct?'matches':'does not match'} ${move.targetRank}${attempt.correct?'':' — returns to hand'}`,`${attempt.card.rank}${attempt.correct?'匹配':'不匹配'}${move.targetRank}${attempt.correct?'':'，退回手牌'}`));
              if(attempt.correct){await CambioPlayback.pause(450,signal);snapTop?.remove();snapTop=face;}
              else{
                face.classList.add('snap-miss');
                const frames=matchMedia('(prefers-reduced-motion:reduce)').matches?[{opacity:1},{opacity:.45},{opacity:1}]:[{transform:'translateX(0)'},{transform:'translateX(-9px)'},{transform:'translateX(9px)'},{transform:'translateX(-7px)'},{transform:'translateX(7px)'},{transform:'translateX(0)'}];
                await animate(face,frames,700,signal);
              }
            }finally{if(!attempt.correct)face.remove();}
            if(!attempt.correct&&!signal.aborted){await fly({...attempt.card,known:true},attemptDiscard,from,signal,0,500);el?.classList.remove('motion-source');}
          },
          preparePenalties:()=>{
            prepareHand(after);snapTop?.remove();snapTop=null;
            $('discard').replaceChildren(card(after.discard_top));
            for(const attempt of move.attempts)if(attempt.penalty_position!=null)hide(slot(after,move.actor,attempt.penalty_position));
          },
          penalty:async attempt=>{
            const target=slot(after,move.actor,attempt.penalty_position);
            await CambioPlayback.revealSlot(target,signal,{reduced:matchMedia('(prefers-reduced-motion:reduce)').matches});
            if(signal.aborted)return;
            caption(say('One unseen penalty card','一张未看的罚牌'));
            await CambioPlayback.landPenalty({source:$('deck').firstElementChild,target,
              createGhost:r=>ghost(null,r),reduced:matchMedia('(prefers-reduced-motion:reduce)').matches},signal);
          }
        },signal);
      }else if(move.kind==='snap'||move.kind==='penalty'){
        await Promise.all(move.slots.map(async s=>{const el=slot(before,...s),r=rect(el);hide(el);await fly(observed(before,...s),r,discard,signal);}));
        if(move.penalties?.length)await Promise.all(move.penalties.map(()=>fly(null,deck,rect(slot(before,move.actor,0)),signal)));
      }else if(move.kind==='peek'){
        await Promise.all(move.slots.map(async s=>{const el=slot(before,...s);if(!el)return;const eye=document.createElement('span');eye.className='motion-eye';eye.textContent='◉';el.append(eye);try{await animate(eye,[{opacity:0},{opacity:1,offset:.2},{opacity:1}],duration,signal);}finally{eye.remove();}}));
      }else{
        if(move.kind==='call')call(after);
        await CambioPlayback.pause(move.kind==='call'?2000:1000,signal);
      }
    }finally{snapTop?.remove();sources.forEach(el=>el.classList.remove('motion-source'));}
  }
  return {animate:animateMove,clear};
}};
