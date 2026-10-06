/* Adapted from the game's card animations; only viewer-authorized snapshots. */
window.CambioEmbedMotion = {create({card,say,caption,call}) {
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
  async function fly(data,from,to,signal,bend=0){
    if(!from||!to||signal.aborted)return;
    const el=ghost(data,from),dx=to.left-from.left,dy=to.top-from.top;
    const frames=matchMedia('(prefers-reduced-motion:reduce)').matches?[{opacity:0},{opacity:1},{opacity:0}]:[
      {transform:'translate(0,0)'},{transform:`translate(${dx/2+bend}px,${dy/2-18}px) rotate(${bend?7:-5}deg)`,offset:.5},
      {transform:`translate(${dx}px,${dy}px) scale(${to.width/from.width},${to.height/from.height})`}];
    try{await animate(el,frames,duration,signal);}finally{el.remove();}
  }
  function clear(){held.splice(0).forEach(el=>el.remove());document.querySelectorAll('.motion-card,.motion-eye').forEach(el=>el.remove());}
  function describe(move,before,after){
    const actor=move.actor??move.slots?.[0]?.[0];
    const who=actor===before.your_index?say('You','你'):say('OPD Student','OPD Student');
    const cards=(move.slots||[]).map(([owner,pos])=>owner===before.your_index?say(`your card ${pos+1}`,`你的第 ${pos+1} 张牌`):say(`OPD Student’s card ${pos+1}`,`OPD Student 的第 ${pos+1} 张牌`));
    const verb=(en,zh)=>say(`${who} ${en}${actor===before.your_index?'':'s'}`,`${who}${zh}`);
    switch(move.kind){
      case 'draw':return say(`${verb('draw','摸')} a card.`,`${who}摸了一张牌。`);
      case 'discard':return say(`${verb('discard','弃掉')} the drawn card.`,`${who}弃掉了刚摸的牌。`);
      case 'replace':return say(`${verb('replace','替换')} card ${move.slots[0][1]+1}.`,`${who}替换了第 ${move.slots[0][1]+1} 张牌。`);
      case 'swap':return say(`Swap ${cards.join(' ↔ ')}.`,`交换${cards.join(' ↔ ')}。`);
      case 'snap':return say(`${who} ${actor===before.your_index?'snap':'snaps'} ${cards.join(', ')}.`,`${who}甩掉了${cards.join('、')}。`);
      case 'peek':return say(`${verb('peek','查看')} at ${cards.join(' and ')}.`,`${who}查看了${cards.join('和')}。`);
      case 'call':return say(`${after.cambio_caller==='You'?'You call':'OPD Student calls'} Cambio. One final turn.`,`${after.cambio_caller==='You'?'你':'OPD Student'}喊了 Cambio，还剩最后一回合。`);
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
      }else if(move.kind==='snap'){
        await Promise.all(move.slots.map(async s=>{const el=slot(before,...s),r=rect(el);hide(el);await fly(observed(before,...s),r,discard,signal);}));
      }else if(move.kind==='peek'){
        await Promise.all(move.slots.map(async s=>{const el=slot(before,...s);if(!el)return;const eye=document.createElement('span');eye.className='motion-eye';eye.textContent='◉';el.append(eye);try{await animate(eye,[{opacity:0},{opacity:1,offset:.2},{opacity:1}],duration,signal);}finally{eye.remove();}}));
      }else{
        if(move.kind==='call')call(after);
        await CambioPlayback.pause(move.kind==='call'?2000:1000,signal);
      }
    }finally{sources.forEach(el=>el.classList.remove('motion-source'));}
  }
  return {animate:animateMove,clear};
}};
