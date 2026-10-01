/* Local lobby review; room/session authorization stays in the existing transport. */
(() => {
 const css=document.createElement('link');css.rel='stylesheet';css.href='/static/css/lobby-preview.css';document.head.append(css);
 const top=document.createElement('header');top.className='lobby-topbar';document.querySelector('.lobby-container').prepend(top);top.append(document.querySelector('.lobby-brand'),$('connection-status'));
 document.querySelector('.lobby-heading h1').textContent='A table for friends.';
 document.querySelector('.lobby-heading p').textContent='Friends, bots, or both. Lowest hand wins.';
 document.querySelector('.intro').hidden=true;
 const info=document.createElement('details');info.className='lobby-help';info.innerHTML='<summary>Seats & reconnecting</summary><p>Your seat stays in this browser. Keep its cookies to return. After 30 seconds offline, the host can offer bot cover; returning players reclaim their seat. Hosting can be transferred if the host stays offline. Nothing changes automatically.</p>';
 document.querySelector('.lobby-container').append(info);
 document.querySelectorAll('.privacy-note:not(#lobby-recovery)').forEach(p=>p.hidden=true);
 const linkDetails=document.createElement('details');linkDetails.className='invite-link-details';linkDetails.innerHTML='<summary>Room link</summary>';
 $('invite-link').before(linkDetails);linkDetails.append($('invite-link'));
 const labels={distilled_student:'OPD · default · ⭐⭐⭐⭐⭐',rollout_baseline:'Belief Rollout · ⭐⭐⭐⭐',tree:'Tree Search · ⭐⭐⭐',balanced:'Base (balanced) · ⭐⭐',aggressive:'Base (aggressive) · ⭐⭐',cautious:'Base (cautious) · ⭐⭐'};
 for(const type of Object.keys(labels)){const option=[...$('player-type').options].find(option=>option.value===type);if(option){option.textContent=labels[type];$('player-type').append(option);}}
 const note=()=>{$('student-note').hidden=true;$('student-note').textContent='';};
 $('player-type').addEventListener('change',note);note();
 const markRoom=data=>{
  document.body.classList.add('seated-lobby');document.body.classList.toggle('full-lobby',data.players.length===6);
  document.querySelector('.lobby-heading h1').textContent='Your table.';
  document.querySelector('.lobby-heading p').textContent='Send the code. Save a seat. Deal when ready.';
  $('player-list').setAttribute('role','list');
  [...$('player-list').children].forEach((row,i)=>{const p=data.players[i];row.setAttribute('role','listitem');row.querySelector('.player-name').textContent=p.name;row.querySelector('.player-name').title=p.name;
   row.querySelector('.player-type').textContent=p.type==='human'?`${p.id===data.your_seat?'You · ':''}${p.host?'Host · ':''}${p.connected?'Online':'Reconnecting'}`:labels[p.type]||p.type;
  });
  // A full table has no add action. Removing a seat restores the same controls.
  $('bot-form').classList.toggle('full-table',data.players.length===6);
 };
 socket.on('lobby_state',markRoom);
 socket.on('connect',()=>{$('connection-status').textContent='Connected';});
 if(room)markRoom(room);
 $('your-name').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();if($('room-code').value.trim())$('join-form').requestSubmit();else $('create-btn').click();}});
 $('copy-link').onclick=async()=>{try{await navigator.clipboard.writeText($('invite-link').value);$('copy-link').textContent='Copied';}catch{linkDetails.open=true;$('invite-link').focus();$('invite-link').select();$('copy-link').textContent='Select & copy';}setTimeout(()=>{$('copy-link').textContent='Copy link';},2000);};
 function viewport(){const h=visualViewport?.height||innerHeight;document.documentElement.style.setProperty('--lobby-height',h+'px');document.body.classList.toggle('short-lobby',h<700);document.body.classList.toggle('keyboard-lobby',h<440);}
 visualViewport?.addEventListener('resize',viewport);window.addEventListener('resize',viewport);viewport();
})();
