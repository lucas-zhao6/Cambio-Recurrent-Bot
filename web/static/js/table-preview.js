/* Shared hand layout, draw landing, and movement for both table shells. */
(() => {
    const $ = id => document.getElementById(id);
    document.body.classList.add('inline-table-preview');
    const table=document.querySelector('.play-table'), sidebar=document.querySelector('.table-sidebar');
    const prompt=$('prompt-area'), hand=document.querySelector('.your-section'), chat=$('table-chat');
    const zone=document.createElement('div');zone.className='player-zone';zone.setAttribute('aria-label','Your hand and current move');
    table.insertBefore(zone,hand);zone.append(hand,prompt);
    const rail=$('opponents-area');
    let mobile=false;
    const roomTools=embeddedTable ? null : mountRoomTools();
    function mountRoomTools(){
        sidebar.prepend(chat);
        rail.tabIndex=0;rail.setAttribute('aria-label','Opponents. Scroll horizontally to see more seats.');
        const railHint=document.createElement('p');railHint.className='opponent-rail-hint';railHint.textContent='Swipe sideways for more players';rail.after(railHint);
        const followButton=document.createElement('button');followButton.type='button';followButton.className='follow-play';followButton.textContent='Follow play';followButton.hidden=true;railHint.append(followButton);
        const connection=document.createElement('span');connection.id='compact-connection';document.querySelector('.game-title').append(connection);
        const notice=document.createElement('button');notice.id='mobile-notice';notice.hidden=true;notice.type='button';
        document.querySelector('.game-header').after(notice);
        const storage=document.createElement('div');storage.hidden=true;document.body.append(storage);
        const info=document.createElement('section');info.className='mobile-table-info';storage.append(info);
        const dialog=document.createElement('dialog');dialog.id='mobile-sheet';dialog.setAttribute('aria-labelledby','mobile-sheet-title');
        // Give the dialog a reading start point instead of auto-focusing its close button.
        // Tab still reaches the close button with the shared :focus-visible keyboard ring.
        dialog.innerHTML='<header><h2 id="mobile-sheet-title" tabindex="-1" autofocus></h2><button type="button" aria-label="Close panel">✕</button></header><div class="mobile-sheet-content"></div>';
        document.body.append(dialog);
        const footer=document.createElement('nav');footer.className='mobile-table-nav';footer.setAttribute('aria-label','Table tools');
        const buttons={};
        for(const [name,label] of [['table','Table'],['activity','Activity'],['rules','Rules']]) {
            const button=document.createElement('button');button.type='button';button.textContent=label;button.dataset.panel=name;
            button.setAttribute('aria-haspopup','dialog');footer.append(button);buttons[name]=button;
        }
        document.querySelector('.game-container').append(footer);
        const chatClose=document.createElement('button');chatClose.id='mobile-chat-close';chatClose.type='button';chatClose.textContent='✕';chatClose.setAttribute('aria-label','Close table chat');
        document.querySelector('.chat-heading').append(chatClose);
        const backdrop=document.createElement('button');backdrop.id='mobile-chat-backdrop';backdrop.type='button';backdrop.setAttribute('aria-label','Close table chat');backdrop.tabIndex=-1;document.body.append(backdrop);
        const nodes=[document.querySelector('.room-toolbar'),$('presence'),document.querySelector('.recovery-policy'),$('recovery-panel'),document.querySelector('.rules-summary'),document.querySelector('.log-section')];
        const markers=new Map(nodes.map(node=>{const marker=document.createComment('preview original location');node.before(marker);return [node,marker];}));
        const rules=document.querySelector('.rules-summary'), log=document.querySelector('.log-section');
        const policy=document.querySelector('.recovery-policy');
        // Native exclusive details plus event fallback for browsers without name support.
        for(const detail of [rules,policy]){
            detail.name='table-reference';
            const closeOther=()=>{for(const other of [rules,policy])if(other!==detail)other.open=false;};
            detail.querySelector('summary').addEventListener('click',()=>{if(!detail.open)closeOther();});
            detail.addEventListener('toggle',()=>{if(detail.open)closeOther();});
        }
        const references=document.createElement('div');references.className='table-references';document.querySelector('.game-layout').append(references);
        // Only the content floats over the felt. Keep the summary at the
        // same coordinates for the second click and for focus restoration.
        document.addEventListener('pointerdown', event => {
            if (mobile || references.contains(event.target)) return;
            rules.open = policy.open = false;
        });
        document.addEventListener('keydown', event => {
            if (mobile || event.key !== 'Escape') return;
            const detail = references.querySelector('details[open]');
            if (!detail) return;
            detail.open = false;
            detail.querySelector('summary').focus({preventScroll:true});
        });
        // Preserve the real composer and all its authenticated handlers.
        const composer=document.createElement('div');composer.className='chat-composer';$('chat-input').before(composer);composer.append($('chat-input'),$('chat-send'));
        $('chat-send').setAttribute('aria-label','Send message');

        const chatStatus=()=>{$('chat-status').classList.toggle('quiet-status',/^(Sent|Connected ·)/.test($('chat-status').textContent));};
        new MutationObserver(chatStatus).observe($('chat-status'),{childList:true,subtree:true,characterData:true});chatStatus();
        // Desktop chat is persistent; Escape must not close a panel whose toggle is hidden.
        $('chat-input').addEventListener('keydown',event=>{if(!mobile&&event.key==='Escape'){event.stopImmediatePropagation();$('chat-input').blur();}},true);
        renderPresence=()=>{
            const solo = connectedPlayers.length > 1 && connectedPlayers.filter(player=>player.type==='human').length === 1;
            document.body.classList.toggle('bot-match', solo);
            if (solo) closeChat();
            $('presence').replaceChildren(...connectedPlayers.map(player=>{
                const chip=document.createElement('span');chip.className='participant-chip';
                const status=coveredSeats.has(player.id)?'Covered':player.type!=='human'?'Bot':player.connected?'Online':'Reconnecting';
                chip.dataset.status=status.toLowerCase();
                const name=CambioPlayers.label(player.name,player.wins);
                const badge=document.createElement('span');badge.textContent=` · ${status}`;chip.append(name,badge);return chip;
            }));
        };
        const media=matchMedia('(max-width:679px)');let sheetContent=null;
        // Results cover the whole table; preserve chat history/drafts underneath.
        const results=$('game-over');
        const syncResults=()=>{
            const open=!results.classList.contains('hidden');
            for (const sibling of results.parentElement.children) {
                if (sibling !== results) sibling.inert = open;
            }
            chat.inert=open;
            if(open){
                rules.open = policy.open = false;
                closeSheet();
                closeChat();
                results.querySelector('.game-over-panel').focus({preventScroll:true});
            }
        };
        new MutationObserver(syncResults).observe(results,{attributes:true,attributeFilter:['class']});syncResults();
        function restoreSheetContent(){
            if(!sheetContent)return;
            // Mobile Rules opens the shared details element. Dismiss that state too,
            // or a later desktop resize restores an overlay over the game controls.
            if(sheetContent===rules)rules.open=false;
            storage.append(sheetContent);sheetContent=null;
        }
        function closeSheet(){if(dialog.open)dialog.close();restoreSheetContent();}
        function openSheet(kind){
            closeChat();closeSheet();
            sheetContent=kind==='table'?info:kind==='activity'?log:rules;
            $('mobile-sheet-title').textContent=kind==='table'?'At this table':kind==='activity'?'Table activity':'House rules';
            if(kind==='rules')rules.open=true;
            dialog.querySelector('.mobile-sheet-content').append(sheetContent);dialog.showModal();
        }
        dialog.querySelector('button').onclick=closeSheet;
        dialog.addEventListener('close',()=>{if(!dialog.open)restoreSheetContent();});
        dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientY<r.top || event.clientY>r.bottom || event.clientX<r.left || event.clientX>r.right)closeSheet();}});
        for(const key of Object.keys(buttons))buttons[key].onclick=()=>openSheet(key);
        notice.onclick=()=>openSheet('table');
        function closeChat(){
            if(!mobile)return;
            $('chat-panel').hidden=true;$('chat-toggle').setAttribute('aria-expanded','false');$('chat-messages').setAttribute('aria-live','off');
            if(document.activeElement===$('chat-input'))$('chat-input').blur();
        }
        chatClose.onclick=()=>{closeChat();$('chat-toggle').focus({preventScroll:true});};backdrop.onclick=closeChat;
        new MutationObserver(()=>{
            document.body.classList.toggle('mobile-chat-open',mobile&&!$('chat-panel').hidden);
            if(mobile&&!$('chat-panel').hidden)closeSheet();
            updateViewport();
        }).observe($('chat-panel'),{attributes:true,attributeFilter:['hidden']});
        function updateViewport(){
            const viewport=window.visualViewport;
            document.documentElement.style.setProperty('--play-viewport-height',`${viewport?.height || innerHeight}px`);
            document.documentElement.style.setProperty('--play-viewport-top',`${viewport?.offsetTop || 0}px`);
            document.body.classList.toggle('short-play-viewport',mobile&&(viewport?.height || innerHeight)<610);
            document.body.classList.toggle('tight-play-viewport',mobile&&(viewport?.height || innerHeight)<510);
            document.body.classList.toggle('keyboard-play-viewport',mobile&&(viewport?.height || innerHeight)<450);
        }
        function setMode(){
            const focused=document.activeElement;const wasOpen=!$('chat-panel').hidden;
            rules.open = policy.open = false;
            closeSheet();mobile=media.matches;document.body.classList.toggle('mobile-table-preview',mobile);
            if(mobile){
                nodes.slice(0,4).forEach(node=>info.append(node));info.append(document.getElementById('card-visibility-control'));storage.append(rules,log);
                document.body.append(chat);footer.append($('chat-toggle'));
                $('chat-panel').hidden=focused!==$('chat-input');
            }else{
                nodes.forEach(node=>markers.get(node).after(node));sidebar.prepend(chat);chat.prepend($('chat-toggle'));
                document.querySelector('.game-header').insertBefore(nodes[0], $('turn-indicator'));
                policy.querySelector('.reference-content').prepend($('presence'));
                references.append(rules,policy,$('card-visibility-control'));
                $('chat-panel').hidden=false;
            }
            $('chat-toggle').setAttribute('aria-expanded',String(!$('chat-panel').hidden));
            $('chat-messages').setAttribute('aria-live',!$('chat-panel').hidden?'polite':'off');
            if(focused===$('chat-input')&&wasOpen)requestAnimationFrame(()=>focused.focus({preventScroll:true}));
            updateViewport();sync();
        }
        function syncRoom(){
            connection.textContent=socket.connected?'Live':'Offline';connection.classList.toggle('offline',!socket.connected);
            railHint.hidden=!mobile||rail.scrollWidth<=rail.clientWidth+2;
            rail.setAttribute('aria-label',mobile?'Opponents. Swipe horizontally between complete player areas.':'Opponents');
            notice.hidden=!mobile || !(recoveryState?.bot_error || recoveryState?.disconnected?.length);
            notice.textContent=recoveryState?.bot_error?'Bot paused · Table options':recoveryState?.disconnected?.length?'Player offline · Table options':'';
            buttons.table.setAttribute('aria-label',`Table ${ROOM_CODE}, players and connection options`);
            followButton.hidden=following||!mobile||rail.scrollWidth<=rail.clientWidth+2;
            railHint.classList.toggle('is-paused',!following);
        }
        return {syncRoom, followButton, updateViewport, media, setMode};
    }

    // A single hand can move its label freely. Neighboring opponents keep
    // their labels at the center of their seats and move the cards together.
    const headerSpans=new Map();
    let headerRound=null;
    const seats=()=>[hand,...rail.querySelectorAll('.opponent')];
    const seatKey=seat=>seat===hand?'self':seat.dataset.owner;
    function headerBoxes(){
        return new Map(seats().map(seat=>{
            const label=seat.querySelector('.your-label,.opponent-name');
            const box=label.getBoundingClientRect(),base=seat.getBoundingClientRect();
            return [seatKey(seat),{left:box.left-base.left,width:box.width}];
        }));
    }
    function alignHeaders(previous){
        const players=seats();
        for(const seat of players){
            const grid=seat.querySelector('.hand-grid,.opp-hand-grid');
            if(!grid?.classList.contains('fixed-slots'))continue;
            const label=seat.querySelector('.your-label,.opponent-name'),key=seatKey(seat);
            const columns=[...grid.children].map(card=>Number(card.style.gridColumn)).filter(Number.isFinite);
            // An empty hand keeps its last center; a fresh empty snapshot uses the opening footprint.
            const span=columns.length?[Math.min(...columns),Math.max(...columns)]:(headerSpans.get(key)||[1,2]);
            const style=getComputedStyle(grid),cardWidth=parseFloat(style.gridTemplateColumns),gap=parseFloat(style.columnGap)||0;
            if(seat!==hand && players.length>2){
                // Shift by the distance between the two midpoints. Keep empty
                // interior columns and the actual slot IDs used by playback.
                const tracks=grid.classList.contains('wide-hand')?3:2;
                const shift=columns.length?(tracks+1-span[0]-span[1])*(cardWidth+gap)/2:0;
                grid.style.setProperty('--column-shift',`${shift}px`);
                continue;
            }
            headerSpans.set(key,span);
            const occupiedLeft=grid.getBoundingClientRect().left-seat.getBoundingClientRect().left+(parseFloat(style.paddingLeft)||0)+(span[0]-1)*(cardWidth+gap);
            const occupiedWidth=(span[1]-span[0]+1)*cardWidth+(span[1]-span[0])*gap;
            // Keep the name/wins readable even when only one column remains.
            const width=Math.max(occupiedWidth,2*cardWidth+gap);
            const left=occupiedLeft+(occupiedWidth-width)/2;
            const target=`${left}:${width}`;
            if(label.dataset.headerTarget===target)continue;
            const old=previous?.get(key);
            label.style.transition='none';
            label.style.width=`${old?.width??width}px`;
            label.style.transform=`translateX(${old?.left??left}px)`;
            label.getBoundingClientRect();
            label.style.transition='';
            label.style.width=`${width}px`;
            label.style.transform=`translateX(${left}px)`;
            label.dataset.headerTarget=target;
        }
    }
    function idleHandShift(felt,grid,style,translation,span){
        const cardWidth=parseFloat(style.gridTemplateColumns),gap=parseFloat(style.columnGap)||0;
        const center=grid.left-translation+(parseFloat(style.paddingLeft)||0)
            +((span[0]+span[1]-2)/2)*(cardWidth+gap)+cardWidth/2;
        return felt.left+felt.width/2-center;
    }
    function alignIdleHand(){
        const grid=$('your-hand');
        // Use the same occupied-column span as the header, including gaps and
        // offscreen rows. Subtract the current animation to avoid feedback.
        const shift=idleHandShift(table.getBoundingClientRect(),grid.getBoundingClientRect(),
            getComputedStyle(grid),new DOMMatrixReadOnly(getComputedStyle(hand).transform).m41,
            headerSpans.get('self')||[1,2]);
        const previous=parseFloat(zone.style.getPropertyValue('--idle-shift'));
        if(Number.isFinite(shift)&&(!Number.isFinite(previous)||Math.abs(shift-previous)>.1)){
            zone.style.setProperty('--idle-shift',`${shift}px`);
            if(layoutOpen===false)settleHand();
        }
    }
    function sync(){
        const state=currentState;
        if(state){
            document.body.dataset.playPhase=state.phase;
            const ownCount=Number($('your-hand').dataset.capacity)||4;
            hand.classList.toggle('extended-hand',ownCount>6);
            hand.classList.toggle('overflow-hand',ownCount>6);
            zone.classList.toggle('wide-player-zone',ownCount>4);
            rail.querySelectorAll('.opponent').forEach(element=>{
                const count=Number(element.querySelector('.opp-hand-grid').dataset.capacity)||4;
                element.classList.toggle('extended-hand',count>6);
                element.classList.toggle('overflow-hand',count>6);
                element.classList.toggle('wide-opponent',count>4);
            });
        }
        alignHeaders();
        alignIdleHand();
        roomTools?.syncRoom();
    }
    let actionable=false, following=true, followEpoch=0, displayedOwners=[], handSettles=Promise.resolve(), layoutOpen=null, layoutEpoch=0;
    const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
    function settleHand(first=false){
        const epoch=++layoutEpoch;
        const duration=first||reduced()?0:260;
        zone.inert=!!duration;zone.classList.toggle('is-settling',!!duration);
        hand.getBoundingClientRect();
        const animations=hand.getAnimations();
        handSettles=(duration?(animations.length?Promise.allSettled(animations.map(a=>a.finished)):new Promise(resolve=>setTimeout(resolve,duration+34))):Promise.resolve()).then(()=>{
            if(epoch===layoutEpoch){zone.inert=false;zone.classList.remove('is-settling');}
        });
    }
    function setLayout(open){
        if(layoutOpen===open)return;
        const first=layoutOpen===null;layoutOpen=open;
        hand.getBoundingClientRect(); // Capture the current interpolated position on interruption.
        zone.classList.toggle('is-idle',!open);
        settleHand(first);
    }
    function setActionable(state, interactive=true){
        const next=!!(interactive&&socket.connected&&!playback?.busy&&(state?.phase==='opening'||state?.legal.some(a=>a.kind!=='draw'&&(a.kind!=='snap'||a.args.length))));
        actionable=next;setLayout(next);zone.classList.toggle('has-actions',next);prompt.setAttribute('aria-hidden',String(!next));
        if(!next)prompt.inert=true;else prompt.inert=false;
    }
    // A tap, keyboard focus, or scrolling a tall hand can all start on a card.
    // Only yield the rail to a deliberate horizontal move with somewhere to go.
    function browseOpponents(delta, start=rail.scrollLeft){
        const end=rail.scrollWidth-rail.clientWidth;
        if(!mobile||!following||end<=2||!delta)return;
        if(delta<0 ? start<=0 : start>=end)return;
        following=false;followEpoch++;sync();
    }
    let swipe=null;
    rail.addEventListener('touchstart',event=>{
        const touch=event.touches[0];
        swipe=event.touches.length===1 ? {x:touch.clientX,y:touch.clientY,left:rail.scrollLeft} : null;
    },{passive:true});
    rail.addEventListener('touchmove',event=>{
        if(!swipe||event.touches.length!==1)return;
        const touch=event.touches[0],dx=swipe.x-touch.clientX,dy=swipe.y-touch.clientY;
        if(Math.max(Math.abs(dx),Math.abs(dy))<12)return;
        if(Math.abs(dx)>Math.abs(dy))browseOpponents(dx,swipe.left);
        swipe=null;
    },{passive:true});
    for(const type of ['touchend','touchcancel'])rail.addEventListener(type,()=>{swipe=null;},{passive:true});
    rail.addEventListener('wheel',event=>{
        if(event.ctrlKey)return;
        if(Math.abs(event.deltaX)>Math.abs(event.deltaY))browseOpponents(event.deltaX);
        else if(event.shiftKey)browseOpponents(event.deltaY);
    },{passive:true});
    rail.addEventListener('keydown',event=>{
        if(event.target!==rail||event.defaultPrevented)return;
        if(['ArrowLeft','Home'].includes(event.key))browseOpponents(-1);
        if(['ArrowRight','End'].includes(event.key))browseOpponents(1);
    });
    async function followOwners(owners,signal){
        displayedOwners=[...new Set(owners.filter(index=>index!==currentState?.your_index&&Number.isInteger(index)))];
        if(!mobile||!following||actionable||signal?.aborted||rail.scrollWidth<=rail.clientWidth+2)return;
        const elements=displayedOwners.map(index=>rail.querySelector(`.opponent[data-owner="${index}"]`)).filter(Boolean);
        if(!elements.length)return;
        const frame=rail.getBoundingClientRect(), positions=elements.map(e=>{const r=e.getBoundingClientRect();return {left:r.left-frame.left+rail.scrollLeft,right:r.right-frame.left+rail.scrollLeft};});
        let left=Math.min(...positions.map(p=>p.left)),right=Math.max(...positions.map(p=>p.right));
        // Targets precede a possibly separate actor. Do not let that third seat
        // displace two swap participants that would otherwise fit together.
        if(right-left>rail.clientWidth-6&&positions.length>2){left=Math.min(...positions.slice(0,2).map(p=>p.left));right=Math.max(...positions.slice(0,2).map(p=>p.right));}
        if(right-left>rail.clientWidth-6){left=positions[0].left;right=positions[0].right;}
        const start=rail.scrollLeft;
        if(left>=start+2&&right<=start+rail.clientWidth-2)return;
        const target=Math.max(0,Math.min(rail.scrollWidth-rail.clientWidth,(left+right-rail.clientWidth)/2));
        const epoch=++followEpoch;rail.style.scrollSnapType='none';
        const began=performance.now(),duration=reduced()?0:220;
        await new Promise(resolve=>{
            function frame(now){
                if(signal?.aborted||epoch!==followEpoch||!following||actionable){resolve();return;}
                const t=duration?Math.min(1,(now-began)/duration):1;
                rail.scrollLeft=start+(target-start)*(1-Math.pow(1-t,3));
                if(t<1)requestAnimationFrame(frame);else resolve();
            }requestAnimationFrame(frame);
        });
        // Leave snap disabled: restoring it can move a manually selected viewport.
    }
    if(roomTools)roomTools.followButton.onclick=()=>{following=true;sync();followOwners(displayedOwners);};
    const originalDecision=renderDecision;
    renderDecision=state=>{originalDecision(state);setActionable(state);};
    const originalBusy=setPlaybackBusy;
    setPlaybackBusy=busy=>{originalBusy(busy);if(busy)setActionable(currentState,false);};
    const originalAnimate=animateMove;
    animateMove=async(before,after,signal)=>{
        const move=CambioPlayback.describeMove(before,after);
        const actor=Number.isInteger(move.actor)?move.actor:[{index:before.your_index,name:before.your_name},...before.opponents].find(p=>p.name===before.current_player)?.index;
        $('move-caption').textContent=moveCaption(move,before,after);$('move-caption').classList.remove('hidden');
        $('turn-indicator').textContent=tableText('Playing move…','出牌中…');
        const ownDraw=move.kind==='draw'&&move.actor===before.your_index&&after.phase==='action';
        if(ownDraw){
            // Lay out the next authorized draw invisibly before measuring its landing
            // point. Controls remain inert until ordered playback reaches that state.
            originalDecision(after);clearCardClickHandlers();setLayout(true);
        }
        await handSettles;
        if(signal.aborted)return;
        await followOwners([...(move.slots||[]).map(slot=>slot[0]),actor],signal);
        if(!signal.aborted){
            if(ownDraw&&window.CambioCardPreview)window.CambioCardPreview.landingRect=prompt.querySelector('.prompt-card')?.getBoundingClientRect();
            try{await originalAnimate(before,after,signal);}finally{if(window.CambioCardPreview)window.CambioCardPreview.landingRect=null;}
        }
    };
    if(playback){playback.animate=animateMove;playback.onBusy=setPlaybackBusy;}
    window.cambioPreview={get actionable(){return actionable;},get following(){return following;},get displayedOwners(){return [...displayedOwners];}};
    const oldRender=renderState;
    renderState=state=>{
        const previousHeaders=state.round_id===headerRound?headerBoxes():null;
        if(state.round_id!==headerRound){headerSpans.clear();headerRound=state.round_id;}
        const scroll=rail.scrollLeft, ownScroll=$('your-hand').scrollTop;
        const opponentScroll=new Map([...rail.querySelectorAll('.opponent')].map(e=>[e.dataset.owner,e.querySelector('.opp-hand-grid').scrollTop]));
        oldRender(state);rail.scrollLeft=scroll;
        for(const grid of [$('your-hand'),...rail.querySelectorAll('.opp-hand-grid')]) {
            if(!grid.classList.contains('fixed-slots')&&grid.children.length>4){
                const order=[2,3,4,0,1,5];
                [...grid.children].sort((a,b)=>{const n=x=>{const p=Number(x.dataset.position);return order.includes(p)?order.indexOf(p):p;};return n(a)-n(b);}).forEach(card=>grid.append(card));
            }
        }
        $('your-hand').scrollTop=ownScroll;
        rail.querySelectorAll('.opponent').forEach(e=>{e.querySelector('.opp-hand-grid').scrollTop=opponentScroll.get(e.dataset.owner)||0;});
        alignHeaders(previousHeaders);
        sync();requestAnimationFrame(sync);
    };
    socket.on('connect',()=>{followEpoch++;displayedOwners=[];sync();});socket.on('disconnect',()=>{followEpoch++;setActionable(currentState,false);sync();});socket.on('recovery_state',()=>requestAnimationFrame(sync));
    if(embeddedTable){
        window.addEventListener('resize',sync);
        return;
    }
    const {media,setMode,updateViewport}=roomTools;
    media.addEventListener('change',setMode);window.addEventListener('resize',()=>{updateViewport();sync();});
    window.visualViewport?.addEventListener('resize',updateViewport);window.visualViewport?.addEventListener('scroll',updateViewport);
    setMode();renderPresence();setActionable(currentState);
})();
