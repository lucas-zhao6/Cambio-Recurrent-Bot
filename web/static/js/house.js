// Both table shells use the same hand renderer, decisions and playback.
// The practice hand connects only when the visitor starts a real round.
const embeddedTable = document.body.classList.contains('embed-arcade');
const socket = embeddedTable ? io({autoConnect:false}) : io();
let currentState = null;
let roomHost = false;
let connectedPlayers = [];
let coveredSeats = new Set();
function renderPresence() {
    document.getElementById('presence').textContent = connectedPlayers.map(p => `${p.name} · ${CambioPlayers.wins(p.wins)}${p.type !== 'human' ? ' · Bot' : coveredSeats.has(p.id) ? ' · Temporary bot' : p.connected ? ' · Online' : ' · Reconnecting'}`).join('  /  ');
}
let pendingSubmission = false;
let lastReplayPresentation = null;
let lastAutoDraw = null;
let playback = null;
if (!embeddedTable) startRoomTable();

function startRoomTable() {
    let bufferedStates = [];
    let playbackFailed = false;
    const playbackScript = document.createElement('script');
    playbackScript.src = '/static/js/house-playback.js';
    playbackScript.onload = () => {
        playback = new CambioPlayback.Playback({present:presentState, animate:animateMove, busy:setPlaybackBusy});
        bufferedStates.forEach(state => playback.receive(state));
        bufferedStates = [];
    };
    playbackScript.onerror = () => {
        playbackFailed = true;
        bufferedStates.forEach(presentFallback);
        bufferedStates = [];
    };
    document.head.appendChild(playbackScript);

    mountTableLayout();

    const visibilityControl = document.getElementById('card-visibility-control');
    const visibilityToggle = document.getElementById('keep-cards-visible');
    let keepCardsVisible = false;
    let fallbackPeekTimer = null;
    let fallbackQueue = [];
    let fallbackState = null;
    let fallbackRevision = -1;
    function resetFallback() {
        clearTimeout(fallbackPeekTimer);
        fallbackPeekTimer = null;
        fallbackQueue = [];
        fallbackState = null;
        fallbackRevision = -1;
    }
    function updateCardVisibility(data) {
        roomHost = data.is_host;
        visibilityControl.hidden = !roomHost;
        visibilityToggle.disabled = !roomHost || !socket.connected;
        keepCardsVisible = data.next_keep_cards_visible === true;
        visibilityToggle.checked = keepCardsVisible;
    }
    socket.on('room_joined', updateCardVisibility);
    socket.on('lobby_state', updateCardVisibility);
    visibilityToggle.addEventListener('change', () => {
        visibilityToggle.disabled = true;
        socket.emit('set_card_visibility', {room_code:ROOM_CODE, keep_cards_visible:visibilityToggle.checked});
    });

    socket.on('connect', () => {
        lastReplayPresentation = null;
        document.getElementById('connection-status').textContent = 'Connected';
        pendingSubmission = false;
        lastAutoDraw = null;
        if (playback) playback.reset();
        bufferedStates = [];
        socket.emit('join_game', {room_code: ROOM_CODE});
    });
    socket.on('disconnect', () => {
        document.getElementById('connection-status').textContent = 'Connection lost · Reconnecting…';
        pendingSubmission = true;
        visibilityToggle.disabled = true;
        resetFallback();
        bufferedStates = [];
        if (playback) playback.reset();
        if (currentState) presentState({...currentState,peek:null,opening_cards:[]}, false);
        clearCardClickHandlers();
        document.querySelectorAll('#prompt-buttons button').forEach(b => {b.disabled = true;});
    });
    socket.on('connect_error', () => {document.getElementById('connection-status').textContent = 'Unable to connect · Reload to try again';});
    socket.on('room_joined', data => {roomHost = data.is_host; document.getElementById('host-result-note').hidden = roomHost; document.querySelectorAll('.go-buttons button').forEach(b => {b.hidden = !roomHost;});});
    socket.on('presence', data => {
        connectedPlayers = data.players;
        renderPresence();
    });
    document.getElementById('invite-button').onclick = async () => {
        try {await navigator.clipboard.writeText(location.origin + '/room/' + ROOM_CODE); document.getElementById('connection-status').textContent = 'Invite link copied';}
        catch {document.getElementById('table-error').textContent = 'Invite friends with room code ' + ROOM_CODE;}
    };
    socket.on('house_state', state => {
        // Covers the fallback renderer too, and existing in-memory server logs.
        state = {...state, log:(state.log || []).filter(line => !line.endsWith(' passed the snap opportunity.'))};
        if (playback) playback.receive(state);
        else if (playbackFailed) presentFallback(state);
        else bufferedStates.push(state);
    });

    function presentFallback(state) {
        if (fallbackState && state.round_id !== fallbackState.round_id) resetFallback();
        if (state.revision <= fallbackRevision) return;
        fallbackRevision = state.revision;
        fallbackQueue.push(state);
        if (!fallbackPeekTimer) drainFallback();
    }
    function drainFallback() {
        while (fallbackQueue.length) {
            fallbackState = fallbackQueue.shift();
            if (fallbackState.peek?.length) {
                pendingSubmission = true;
                setPlaybackBusy(true);
                presentState(fallbackState, false);
                fallbackPeekTimer = setTimeout(() => {
                    fallbackPeekTimer = null;
                    fallbackState = {...fallbackState,peek:null};
                    presentState(fallbackState, false);
                    drainFallback();
                }, 3500);
                return;
            }
        }
        setPlaybackBusy(false);
        if (fallbackState) presentState(fallbackState, true);
    }

    socket.on('error', data => {
        pendingSubmission = false;
        visibilityToggle.checked = keepCardsVisible;
        visibilityToggle.disabled = !roomHost || !socket.connected;
        if (currentState && !playback?.busy) { clearCardClickHandlers(); renderDecision(currentState); }
        document.getElementById('prompt-area').classList.remove('hidden');
        document.getElementById('table-error').textContent = data.message;
    });
    socket.on('return_to_lobby', data => {window.location.href = data.url;});
    socket.on('game_restarted', () => {
        document.getElementById('game-over').classList.add('hidden');
        lastAutoDraw = null;
        socket.emit('join_game', {room_code: ROOM_CODE});
    });
}

function presentedHand(state, owner, cards) {
    return cards.map(card => {
        const peek = [...(state.opening_cards || []),...(state.peek || [])].find(p => p.owner === owner && p.position === card.position);
        return peek ? {...card,...peek,known:true} : card;
    });
}

function presentState(state, interactive) {
    currentState = state;
    clearCardClickHandlers();
    renderState(state);
    if (!interactive) {
        document.querySelectorAll('#prompt-buttons button').forEach(button => {button.disabled = true;});
        const turn = document.getElementById('turn-indicator');
        turn.textContent = tableText('Playing move…','出牌中…');
        turn.className = 'turn-indicator waiting';
    }
    if (state.phase !== 'over') document.getElementById('game-over').classList.add('hidden');
    if (state.replay_recording && socket.connected) {
        const key = JSON.stringify([state.round_id,state.revision,Boolean(state.peek?.length || state.opening_cards?.length),interactive]);
        if (lastReplayPresentation !== key) {
            lastReplayPresentation = key;
            socket.emit('replay_presented', {room_code:ROOM_CODE, round_id:state.round_id,
                revision:state.revision, peek_visible:Boolean(state.peek?.length || state.opening_cards?.length), interactive});
        }
    }
    if (interactive) {
        pendingSubmission = !socket.connected;
        if (socket.connected) renderDecision(state);
        if (state.phase === 'over') renderResults(state);
    }
}

function setPlaybackBusy(busy) {
    document.querySelector('.play-table').classList.toggle('is-playing', busy);
    if (busy) {
        clearCardClickHandlers();
        document.querySelectorAll('#prompt-buttons button').forEach(b => {b.disabled = true;});
        document.getElementById('prompt-buttons').innerHTML = '';
        document.getElementById('phase-title').textContent = tableText('On the table','牌桌动态');
    } else {
        document.querySelectorAll('.motion-card,.motion-eye').forEach(e => e.remove());
        document.querySelectorAll('.motion-source,.motion-target').forEach(e => e.classList.remove('motion-source','motion-target'));
        const caption = document.getElementById('move-caption');
        if (caption) caption.classList.add('hidden');
    }
}
function mountTableLayout() {
    const layout = document.createElement('main');
    layout.className = 'game-layout';
    const table = document.createElement('section');
    table.className = 'play-table';
    table.setAttribute('aria-label', 'Card table');
    table.innerHTML = '<div class="table-heading"><span>House rules</span><span>Lowest hand wins</span></div>';
    for (const selector of ['#opponents-area', '.table-center', '.your-section']) {
        table.appendChild(document.querySelector(selector));
    }
    const footnote = document.createElement('p');
    footnote.className = 'table-footnote';
    footnote.textContent = 'Positions stay numbered · Gold outlines mark available moves';
    table.appendChild(footnote);
    const caption = document.createElement('div');
    caption.id = 'move-caption';
    caption.className = 'move-caption hidden';
    caption.setAttribute('role', 'status');
    table.appendChild(caption);
    const sidebar = document.createElement('aside');
    sidebar.className = 'table-sidebar';
    sidebar.setAttribute('aria-label', 'Your move and game activity');
    const prompt = document.getElementById('prompt-area');
    prompt.insertAdjacentHTML('afterbegin', '<h1 id="phase-title" class="phase-title">Your move</h1>');
    document.getElementById('prompt-text').setAttribute('aria-live', 'polite');
    document.querySelector('.log-title').textContent = 'Table activity';
    document.querySelector('.log-help').textContent = 'Latest first';
    const rules = document.querySelector('.rules-summary');
    rules.innerHTML = `<summary>Rules for this table</summary>
        <ol>
            <li><strong>Start with four cards.</strong> You know your bottom two. The discard pile starts empty.</li>
            <li><strong>Draw from the deck.</strong> Replace one of your cards or discard the draw. You cannot take from the discard pile.</li>
            <li><strong>Use a power—or skip it.</strong> Only discarding the card you just drew offers a power. Discarding a replaced card does not.
                <dl class="rules-powers">
                    <dt>7 / 8</dt><dd>Peek at one of your cards.</dd>
                    <dt>9 / 10</dt><dd>Peek at an opponent’s card.</dd>
                    <dt>J / Q</dt><dd>Swap any two cards without peeking.</dd>
                    <dt>Black K</dt><dd>Select your card and an opponent’s, peek at both, then decide whether to swap.</dd>
                </dl>
            </li>
            <li><strong>Snap matching ranks.</strong> Select any of your cards after a discard. Matches leave your hand; each miss is revealed to everyone, returns to your hand, and adds one unseen penalty card. Rank must match, not point value. Snapping is optional and never activates powers.</li>
            <li><strong>Call Cambio at the end of your turn.</strong> Each opponent gets one final turn. An empty hand automatically calls Cambio when your next turn starts.</li>
            <li><strong>Lowest total wins.</strong> A = 1; 2–10 = face value; J, Q and black K = 10; red K = −1; Joker = 0. Tied lowest totals draw. No calling bonus or penalty.</li>
        </ol>
        <p class="rules-note">Positions: 2 · 3 above, 0 · 1 below. Snaps leave empty spots. Penalties fill the lowest empty spot first.</p>`;
    for (const element of [prompt, document.querySelector('.log-section')]) sidebar.appendChild(element);
    const tableColumn = document.createElement('div');
    tableColumn.className = 'table-column';
    tableColumn.append(table, rules, document.getElementById('card-visibility-control'));
    layout.append(tableColumn, sidebar);
    document.querySelector('.game-container').insertBefore(layout, document.getElementById('game-over'));
}

function markSelected(owner, position, append = false) {
    if (!append) document.querySelectorAll('.card-selected').forEach(card => card.classList.remove('card-selected'));
    const selector = owner === currentState.your_index ? '#your-hand .card' : `.opp-hand-grid .card[data-opp-index="${owner}"]`;
    const card = document.querySelector(`${selector}[data-position="${position}"]`);
    if (card) card.classList.add('card-selected');
}

function spotName(position) {
    return ['bottom left','bottom middle','top left','top middle','top right','bottom right'][position] || `row ${3+Math.floor((position-6)/3)}, ${['left','middle','right'][(position-6)%3]}`;
}

function labelCard(element, data, owner, position) {
    element.type = 'button';
    element.disabled = true;
    element.setAttribute('aria-label', `${owner}, position ${position}: ${data && data.known ? data.rank + ' of ' + data.suit : 'unknown card'}`);
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function readyOpening() {
    if (!socket.connected || pendingSubmission || !currentState?.opening_pending) return;
    pendingSubmission = true;
    document.querySelectorAll('#prompt-buttons button').forEach(b => {b.disabled = true;});
    // Hide this seat's opening peek immediately on Ready; a reconnect restores
    // it only if the server did not receive the acknowledgement.
    currentState = {...currentState, opening_cards:[]};
    renderState(currentState);
    socket.emit('opening_ready', {room_code:ROOM_CODE, round_id:currentState.round_id});
}

function submitAction(action) {
    if (!socket.connected || pendingSubmission || playback?.busy || !action) return;
    pendingSubmission = true;
    clearCardClickHandlers();
    document.querySelectorAll('#prompt-buttons button').forEach(button => {button.disabled = true;});
    document.getElementById('table-error').textContent = '';
    socket.emit('decision', {room_code:ROOM_CODE, player_id:PLAYER_ID, decision:{...action, revision:currentState.revision, round_id:currentState.round_id}});
}

function renderDecision(state) {
    const area = document.getElementById('prompt-area');
    const text = document.getElementById('prompt-text');
    const buttons = document.getElementById('prompt-buttons');
    area.classList.remove('hidden');
    buttons.innerHTML = '';
    const legal = state.legal;
    if (state.phase === 'opening') {
        document.getElementById('phase-title').textContent = tableText('Opening peek','开局看牌');
        text.textContent = state.opening_pending ? tableText('Remember your bottom two cards.','记住下面两张牌。') : tableText('Waiting for everyone to be ready…','等待其他玩家准备好…');
        if (state.opening_pending) addButton(buttons, tableText('Ready','准备好了'), readyOpening);
        return;
    }
    const titles = {
        draw:tableText('Drawing…','正在摸牌…'), action:tableText('Your draw','刚摸的牌'),
        peek_own:tableText('Peek at your hand','看自己的牌'), peek_other:tableText('Peek at an opponent','看对手的牌'),
        blind_swap:tableText('Swap two cards','交换两张牌'), king_target:tableText('Checked swap','先看再换'),
        king_decide:tableText('Swap cards?', '要交换吗？'), snap:tableText('Snap','甩牌'),
        call:tableText('End your turn','结束回合'), over:tableText('Round complete','本局结束')
    };
    document.getElementById('phase-title').textContent = legal.length ? (titles[state.phase] || tableText('Your move','轮到你了')) : (state.phase === 'over' ? titles.over : tableText('Across the table','对方回合'));
    if (!legal.length) {
        text.textContent = state.phase === 'over' ? '' : ['snap','snap_window'].includes(state.phase) ? tableText('Waiting for the table…','等待其他玩家…') : tableText(`${state.current_player}${state.current_player_type === 'human' ? ' is choosing…' : ' · Bot is thinking…'}`, `${state.current_player} 正在思考…`);
        return;
    }
    const find = (kind,args=[]) => legal.find(a => a.kind === kind && JSON.stringify(a.args) === JSON.stringify(args));
    const button = (label,action,style='') => addButton(buttons,label,() => submitAction(action),style);
    const skipPower = find('skip_power');
    if (skipPower) button(tableText('Skip','跳过'), skipPower, 'btn-secondary');
    const ownerIndex = owner => owner === 'self' ? state.your_index : Number(owner);
    if (state.phase === 'draw') {
        text.textContent = '';
        const draw = find('draw');
        const drawKey = `${state.round_id}:${state.revision}`;
        // Repeated broadcasts must not submit the same automatic move twice.
        if (draw && lastAutoDraw !== drawKey) {
            lastAutoDraw = drawKey;
            submitAction(draw);
        }
    } else if (state.phase === 'action') {
        const card = state.held;
        text.innerHTML = `<div class="prompt-card-area">${buildPromptCard(card.rank,card.suit)}<div class="prompt-card-desc">${tableText('Choose a card to replace.', '选一张手牌换掉。')}</div></div>`;
        button(tableText('Discard','弃掉'),find('discard'),'btn-secondary');
        makeHandClickable(pos => submitAction(find('replace',[pos])));
    } else if (state.phase === 'peek_own' || state.phase === 'peek_other') {
        text.textContent = tableText('Choose a highlighted card.','选择一张亮起的牌。');
        makeAllCardsClickable((owner,pos) => submitAction(find('peek',[ownerIndex(owner),pos])), (owner,pos) => !!find('peek',[ownerIndex(owner),pos]));
    } else if (state.phase === 'blind_swap') {
        text.textContent = tableText('Choose the first card.','选择第一张牌。');
        let first = null;
        const swaps = legal.filter(a => a.kind === 'swap');
        const contains = (a,q,pos) => (a.args[0] === q && a.args[1] === pos) || (a.args[2] === q && a.args[3] === pos);
        const bindTargets = () => {
            clearCardClickHandlers();
            makeAllCardsClickable((owner,pos) => {
                const q = ownerIndex(owner);
                if (!first) {
                    first = [q,pos];
                    text.textContent = tableText('Choose the second card.','选择第二张牌。');
                    bindTargets();
                    return;
                }
                if (first[0] === q && first[1] === pos) return;
                const pair = [first,[q,pos]].sort((a,b) => a[0]-b[0] || a[1]-b[1]);
                submitAction(find('swap',pair.flat()));
            }, (owner,pos) => {
                const q = ownerIndex(owner);
                return swaps.some(a => contains(a,q,pos) && (!first ||
                    ((q !== first[0] || pos !== first[1]) && contains(a,...first))));
            });
            if (first) markSelected(...first);
        };
        bindTargets();
        addButton(buttons,tableText('Choose again','重选'),() => {clearCardClickHandlers();renderDecision(state);},'btn-muted');
    } else if (state.phase === 'king_target') {
        text.textContent = tableText('Choose your swap card.','选一张要交换的手牌。');
        let own = null;
        const bindTargets = () => {
            clearCardClickHandlers();
            makeAllCardsClickable((owner,pos) => {
                const q = ownerIndex(owner);
                if (q === state.your_index) {
                    own = pos;
                    text.textContent = tableText('Choose an opponent’s card. Peek at both.','选一张对手的牌，再看双方的牌。');
                    bindTargets();
                } else if (own !== null) {
                    submitAction(find('king_peek',[own,q,pos]));
                }
            }, (owner,pos) => {
                const q = ownerIndex(owner);
                return legal.some(a => a.kind === 'king_peek' &&
                    (q === state.your_index ? a.args[0] === pos : own !== null &&
                        a.args[0] === own && a.args[1] === q && a.args[2] === pos));
            });
            if (own !== null) markSelected(state.your_index, own);
        };
        bindTargets();
    } else if (state.phase === 'king_decide') {
        const [own,q,pos] = state.king_targets;
        const opponent = state.opponents.find(o => o.index === q);
        const card = opponent.cards.find(c => c.position === pos);
        const ownCard = state.own_hand.find(c => c.position === own);
        const face = c => c?.known ? buildPromptCard(c.rank,c.suit) : buildPromptCard(null,null);
        text.innerHTML = `<div class="checked-swap-pair"><div>${face(ownCard)}<span>${tableText('You','你')}</span></div><span aria-hidden="true">↔</span><div>${face(card)}<span>${escapeHtml(opponent.name)}</span></div></div>`;
        markSelected(state.your_index, own);
        markSelected(q, pos, true);
        button(tableText('Swap','交换'),find('confirm_swap'));
        button(tableText('Keep','保留'),find('keep'),'btn-secondary');
    } else if (state.phase === 'snap') {
        text.textContent = tableText('Select matching ranks. Each miss adds a card.','选出和弃牌同牌面的手牌。每甩错一张，罚摸一张。');
        const allowed = new Set(state.snap_targets || state.own_hand.map(c => c.position));
        const selected = new Set();
        button(tableText('Skip','跳过'),find('snap'),'btn-secondary');
        const confirm = document.createElement('button');
        confirm.className = 'btn btn-primary';
        confirm.textContent = tableText('Snap','甩牌');
        confirm.disabled = true;
        confirm.onclick = () => submitAction({kind:'snap',args:[...selected].sort((a,b)=>a-b)});
        buttons.appendChild(confirm);
        makeHandClickable(pos => {
            if (!allowed.has(pos)) return;
            if (selected.has(pos)) selected.delete(pos); else selected.add(pos);
            const card = document.querySelector(`#your-hand .card[data-position="${pos}"]`);
            card.classList.toggle('card-selected',selected.has(pos));
            card.setAttribute('aria-pressed',String(selected.has(pos)));
            confirm.disabled = !selected.size;
            confirm.textContent = selected.size ? tableText(`Snap ${selected.size} card${selected.size === 1 ? '' : 's'}`,`甩掉 ${selected.size} 张牌`) : tableText('Snap','甩牌');
        }, false, pos => allowed.has(pos));
    } else if (state.phase === 'call') {
        text.textContent = tableText('Cambio gives opponents one last turn.','喊 Cambio 后，每位对手还能走一回合。');
        button(tableText('Continue','继续'),find('continue'),'btn-secondary');
        button(tableText('Call Cambio','喊 Cambio'),find('call'),'btn-cambio');
    }
}

function tableText(en, zh) {
    return document.documentElement?.lang === 'zh' ? zh : en;
}

function renderResults(state) {
    const results = document.getElementById('game-over-results');
    results.innerHTML = '';
    const winner = document.createElement('div');
    winner.className = 'go-winner';
    const name = state.winners[0];
    if (state.winners.length > 1) {
        winner.textContent = tableText(`Draw: ${state.winners.join(', ')}`, '平局');
    } else if (name === 'You') {
        winner.textContent = tableText('You win!', '你赢了！');
    } else {
        winner.textContent = tableText(`${name} wins!`, `${name} 获胜！`);
    }
    results.appendChild(winner);
    const note = document.createElement('p');
    note.textContent = tableText('Lowest hand total wins. No Cambio bonus or penalty.','手牌总点数最低者获胜。喊 Cambio 不加分也不扣分。');
    results.appendChild(note);
    for (const player of state.results) {
        const row = document.createElement('div');
        row.className = 'go-player' + (state.winners.includes(player.name) ? ' go-winner-row' : '');
        const label = document.createElement('div');
        label.append(CambioPlayers.label(player.name === 'You' ? tableText('You','你') : player.name, player.wins));
        const score = document.createElement('span');
        score.textContent = tableText(` · ${player.score} points`, ` · ${player.score} 分`);
        label.append(score);
        row.appendChild(label);
        const cards = document.createElement('div');
        cards.className = 'go-cards';
        cards.innerHTML = player.cards.map(c => `<div class="card card-face card-sm ${getSuitClass(c.suit)}">${buildCardInner(c.rank,c.suit)}</div>`).join('');
        row.appendChild(cards);
        results.appendChild(row);
    }
    document.getElementById('game-over').classList.remove('hidden');
}
function playAgain() {socket.emit('play_again', {room_code:ROOM_CODE, round_id:currentState.round_id});}
function playAgainSame() {socket.emit('play_again_same', {room_code:ROOM_CODE, round_id:currentState.round_id});}

function renderState(state) {
    // Turn indicator
    const turnEl = document.getElementById('turn-indicator');
    if (state.phase === 'over') {
        turnEl.textContent = tableText('Round complete','本局结束');
        turnEl.className = 'turn-indicator';
    } else if (state.is_your_turn) {
        turnEl.textContent = tableText('Your Turn','轮到你了');
        turnEl.className = 'turn-indicator your-turn';
    } else {
        turnEl.textContent = ['snap','snap_window'].includes(state.phase) ? tableText('Waiting for the table…','等待其他玩家…') : tableText(`Waiting for ${state.current_player}...`, `等待 ${state.current_player} 出牌…`);
        turnEl.className = 'turn-indicator waiting';
    }

    const cambioEl = document.getElementById('cambio-banner');
    if (state.cambio_called && state.phase !== 'over') {
        cambioEl.textContent = tableText(`CAMBIO called by ${state.cambio_caller}! Final round.`, `${state.cambio_caller === 'You' ? '你' : state.cambio_caller} 喊了 Cambio！最后一轮。`);
        cambioEl.classList.remove('hidden');
    } else {
        cambioEl.classList.add('hidden');
    }

    // Deck
    document.getElementById('deck-count').textContent = state.deck_count;

    // Discard
    const discardEl = document.getElementById('discard-pile');
    if (state.discard_top) {
        discardEl.innerHTML = buildCardInner(state.discard_top.rank, state.discard_top.suit);
        discardEl.className = 'card card-face discard-card ' + getSuitClass(state.discard_top.suit);
    } else {
        discardEl.innerHTML = `<span class="empty-label">${tableText('Empty','空')}</span>`;
        discardEl.className = 'card discard-card empty';
    }

    // Opponents
    renderOpponents(state.opponents.map(p => ({...p,cards:presentedHand(state,p.index,p.cards)})));

    const handLabel = document.getElementById('hand-label');
    handLabel.replaceChildren(CambioPlayers.label(tableText(state.your_name, '你'), state.your_wins));
    if (state.own_hand.length > 6) {
        const count = document.createElement('span');
        count.className = 'own-hand-count';
        count.textContent = tableText(`${state.own_hand.length} cards`, `${state.own_hand.length} 张`);
        handLabel.append(count);
    }

    // Your hand (2x2 grid: positions 2,3 on top, 0,1 on bottom)
    renderHand(presentedHand(state,state.your_index,state.own_hand),state.hand_capacity);

    // Log
    if (!embeddedTable) renderLog(state.log || []);
}

function renderOpponents(opponents) {
    const area = document.getElementById('opponents-area');
    area.classList.toggle('many-opponents', opponents.length > 3);
    area.innerHTML = '';
    opponents.forEach(opp => {
        const div = document.createElement('div');
        div.className = 'opponent';
        div.dataset.owner = opp.index;
        div.innerHTML = `<div class="opponent-name"><span class="player-name-line"><bdi class="player-name-text">${escapeHtml(opp.name)}</bdi><span class="player-wins"> · ${CambioPlayers.wins(opp.wins)}</span></span><span class="opp-card-count">(${opp.hand_size} ${document.documentElement?.lang === 'zh' ? '张' : opp.hand_size === 1 ? 'card' : 'cards'})</span></div>`;
        const hand = document.createElement('div');
        hand.className = 'opp-hand-grid';

        // 2x2 grid for opponents too: positions 2,3 on top row, 0,1 on bottom
        const topRow = [];
        const bottomRow = [];
        for (let i = 0; i < opp.hand_size; i++) {
            if (i < 2) bottomRow.push(i);
            else topRow.push(i);
        }
        const ordered = opp.hand_size>4 ? [...topRow.slice(0,3), ...bottomRow, ...topRow.slice(3)] : [...topRow,...bottomRow];
        hand.classList.toggle('wide-hand',opp.hand_size>4);
        div.classList.toggle('overflow-hand',opp.hand_size>6);
        hand.classList.toggle('scrolling-hand',opp.hand_size>6);
        hand.setAttribute('aria-label',`${opp.name}'s hand, ${opp.hand_size} cards`);
        hand.tabIndex=opp.hand_size>6?0:-1;

        ordered.forEach(i => {
            const cardData = opp.cards && opp.cards[i];
            const position=cardData?.position ?? i;
            const card = document.createElement('button');
            labelCard(card, cardData, opp.name, position);
            card.dataset.oppIndex = opp.index;
            card.dataset.position = position;
            if (cardData && cardData.known) {
                card.className = 'card card-face card-sm ' + getSuitClass(cardData.suit);
                card.innerHTML = buildCardInner(cardData.rank, cardData.suit);
            } else {
                card.className = 'card card-back card-sm';
                card.innerHTML = '';
            }
            hand.appendChild(card);
        });
        fixedHandLayout(hand,opp.hand_capacity ?? Math.max(4,...opp.cards.map(c=>c.position+1)));
        div.appendChild(hand);
        area.appendChild(div);
    });
}

// Grid cells, not placeholder cards: a vacated spot is bare tabletop.
function fixedHandLayout(grid, capacity) {
    capacity=Math.max(4,capacity||4);
    grid.dataset.capacity=capacity;
    grid.tabIndex=capacity>6?0:-1;
    if(capacity>6 && !grid.getAttribute('aria-label').includes('Scroll for more')) grid.setAttribute('aria-label',grid.getAttribute('aria-label')+'. Scroll for more.');
    grid.classList.add('fixed-slots');
    grid.classList.toggle('wide-hand',capacity>4);
    grid.classList.toggle('scrolling-hand',capacity>6);
    for (const card of grid.children) {
        const slot=Number(card.dataset.position);
        const [row,column]=slot<4?[slot<2?2:1,slot%2+1]:slot<6?[slot===4?1:2,3]:[3+Math.floor((slot-6)/3),(slot-6)%3+1];
        card.style.gridRow=String(row);card.style.gridColumn=String(column);
    }
}

function renderHand(hand, capacity) {
    const container = document.getElementById('your-hand');
    container.innerHTML = '';

    // Reorder: positions 2+ (top/far), then 0,1 (bottom/close to player)
    const bottom = hand.filter(c => c.position < 2);
    const top = hand.filter(c => c.position >= 2);
    const ordered = hand.length>4 ? [...top.slice(0,3), ...bottom, ...top.slice(3)] : [...top,...bottom];
    container.classList.toggle('wide-hand',hand.length>4);
    container.classList.toggle('scrolling-hand',hand.length>6);
    container.setAttribute('aria-label',`Your hand, ${hand.length} cards${hand.length>6?'. Scroll for more.':''}`);
    container.tabIndex=hand.length>6?0:-1;

    ordered.forEach(c => {
        const card = document.createElement('button');
        labelCard(card, c, 'Your hand', c.position);
        card.dataset.position = c.position;
        const eyeHtml = c.compromised ? '<span class="card-eye" role="img" aria-label="An opponent has seen this card" title="An opponent has seen this card"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></span>' : '';
        if (c.known) {
            card.className = 'card card-face ' + getSuitClass(c.suit);
            card.innerHTML = buildCardInner(c.rank, c.suit) + eyeHtml;
        } else {
            card.className = 'card card-back';
            card.innerHTML = eyeHtml;
        }
        container.appendChild(card);
    });
    fixedHandLayout(container,capacity ?? Math.max(4,...hand.map(c=>c.position+1)));
}

function buildCardInner(rank, suit) {
    const src = window.CambioDeck.url(rank, suit);
    const label = rank === 'Joker' ? 'Joker' : rank + ' of ' + suit;
    return '<img class="card-art" src="' + src + '" alt="' + escapeHtml(label) + '" draggable="false">';
}

function buildCardBack() {
    return '<img class="card-art" src="/static/arcade/deck/back.webp" alt="" draggable="false">';
}

function buildPromptCard(rank, suit) {
    if (rank == null) return `<div class="card card-back prompt-card" aria-label="Face-down card">${buildCardBack()}</div>`;
    const suitClass = getSuitClass(suit);
    const inner = buildCardInner(rank, suit);
    return `<div class="card card-face prompt-card ${suitClass}">${inner}</div>`;
}

function renderLog(log) {
    const logEl = document.getElementById('game-log');
    const previousScroll = logEl.scrollTop;
    logEl.innerHTML = '';
    [...log].reverse().forEach(entry => {
        entry=entry.replace(/(Dealt four cards each; bottom positions 0 and 1 are known\.) house-v[\w.-]+$/, 'Dealt four cards each. Remember your bottom two.').replace('bottom positions 0 and 1','bottom two cards').replace(/position (\d+)/g,(_,position)=>spotName(Number(position)));
        const div = document.createElement('div');
        div.className = 'log-entry';
        const match = entry.match(/^Turn (\d+) · (.*)$/);
        if (match) {
            const turn = document.createElement('span');
            turn.className = 'log-turn';
            turn.textContent = `Turn ${match[1]}`;
            div.append(turn, document.createTextNode(match[2]));
        } else div.textContent = entry;
        logEl.appendChild(div);
    });
    // Preserve the reader's place when a repeated state is broadcast.
    logEl.scrollTop = previousScroll;
}


function addButton(container, label, onClick, className) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.className = 'btn ' + (className || 'btn-primary');
    btn.addEventListener('click', onClick);
    container.appendChild(btn);
}

function getSuitClass(suit) {
    if (!suit) return '';
    return (suit === 'Hearts' || suit === 'Diamonds') ? 'suit-red' : 'suit-black';
}

function getSuitSymbol(suit) {
    switch (suit) {
        case 'Hearts': return '\u2665';
        case 'Diamonds': return '\u2666';
        case 'Clubs': return '\u2663';
        case 'Spades': return '\u2660';
        default: return '';
    }
}

let activeClickHandlers = [];

function clearCardClickHandlers() {
    activeClickHandlers.forEach(({ el, handler }) => {
        el.removeEventListener('click', handler);
        el.classList.remove('card-clickable', 'card-stickable', 'card-selected');
        el.disabled = true;
    });
    activeClickHandlers = [];
    document.querySelectorAll('.card-selected').forEach(card => card.classList.remove('card-selected'));
}

function makeHandClickable(callback, unknownOnly, allowed = () => true) {
    const handCards = document.querySelectorAll('#your-hand .card');
    handCards.forEach(card => {
        if (unknownOnly && card.classList.contains('card-face')) return;
        if (!allowed(Number(card.dataset.position))) return;
        card.classList.add('card-clickable');
        card.disabled = false;
        const handler = () => callback(parseInt(card.dataset.position));
        card.addEventListener('click', handler);
        activeClickHandlers.push({ el: card, handler });
    });
}

function makeOpponentClickable(callback) {
    const oppCards = document.querySelectorAll('.opp-hand-grid .card');
    oppCards.forEach(card => {
        card.classList.add('card-clickable');
        card.disabled = false;
        const handler = () => callback(parseInt(card.dataset.oppIndex), parseInt(card.dataset.position));
        card.addEventListener('click', handler);
        activeClickHandlers.push({ el: card, handler });
    });
}

function makeAllCardsClickable(callback, allowed = () => true) {
    // callback(owner, position) — owner is 'self' or opponent player index
    const handCards = document.querySelectorAll('#your-hand .card');
    handCards.forEach(card => {
        if (!allowed('self',Number(card.dataset.position))) return;
        card.classList.add('card-clickable');
        card.disabled = false;
        const handler = () => callback('self', parseInt(card.dataset.position));
        card.addEventListener('click', handler);
        activeClickHandlers.push({ el: card, handler });
    });
    const oppCards = document.querySelectorAll('.opp-hand-grid .card');
    oppCards.forEach(card => {
        if (!allowed(Number(card.dataset.oppIndex),Number(card.dataset.position))) return;
        card.classList.add('card-clickable');
        card.disabled = false;
        const handler = () => callback(parseInt(card.dataset.oppIndex), parseInt(card.dataset.position));
        card.addEventListener('click', handler);
        activeClickHandlers.push({ el: card, handler });
    });
}

function slotElement(state, owner, position) {
    const scope = owner === state.your_index ? '#your-hand' : `.opponent[data-owner="${owner}"]`;
    return document.querySelector(`${scope} .card[data-position="${position}"]`);
}

function observedCard(state, owner, position) {
    return owner === state.your_index ? state.own_hand.find(c => c.position === position) :
        state.opponents.find(p => p.index === owner)?.cards.find(c => c.position === position);
}

function heldRect(state, owner) {
    if (owner === state.your_index) {
        const prompt = document.querySelector('#prompt-text .prompt-card');
        if (prompt) return prompt.getBoundingClientRect();
    }
    const hand = owner === state.your_index ? document.getElementById('your-hand') : document.querySelector(`.opponent[data-owner="${owner}"] .opp-hand-grid`);
    const r = (hand || document.querySelector('.table-center')).getBoundingClientRect();
    return {left:r.left + r.width / 2 + 36, top:r.top + 12, width:50, height:68};
}

function motionCard(data, rect) {
    const card = document.createElement('div');
    card.className = 'card motion-card ' + (data?.rank ? `card-face ${getSuitClass(data.suit)}` : 'card-back');
    card.setAttribute('aria-hidden','true');
    if (data?.rank) card.innerHTML = buildCardInner(data.rank,data.suit);
    Object.assign(card.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`});
    document.body.appendChild(card);
    return card;
}

async function runMotion(element, frames, duration, signal) {
    if (signal.aborted) return;
    const animation = element.animate(frames, {duration,easing:'cubic-bezier(.3,.05,.2,1)',fill:'forwards'});
    const cancel = () => animation.cancel();
    signal.addEventListener('abort',cancel,{once:true});
    try { await animation.finished; } catch (_) { /* Restart/reconnect cancels old visuals. */ }
    finally { signal.removeEventListener('abort',cancel); }
}

async function flyCard(data, from, to, signal, bend=0, duration=1200) {
    if (!from || !to || signal.aborted) return;
    const ghost = motionCard(data, from);
    const dx = to.left - from.left, dy = to.top - from.top;
    const scaleX = to.width/from.width, scaleY = to.height/from.height;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const frames = reduced ? [{opacity:0},{opacity:1},{opacity:0}] : [
        {transform:'translate(0,0) rotate(0deg)'},
        {transform:`translate(${dx/2+bend}px,${dy/2-22}px) rotate(${bend ? 8 : -5}deg)`,offset:.5},
        {transform:`translate(${dx}px,${dy}px) rotate(0deg) scale(${scaleX},${scaleY})`}
    ];
    try { await runMotion(ghost, frames, duration, signal); }
    finally { ghost.remove(); }
}

// Visible clipping for an in-hand card, including overflow grids and the
// mobile opponent rail. A moving back never escapes its scroll viewport.
function handClip(element) {
    let left=0, top=0, right=innerWidth, bottom=innerHeight;
    for (let parent=element.parentElement; parent; parent=parent.parentElement) {
        const style=getComputedStyle(parent), rect=parent.getBoundingClientRect();
        if (/auto|scroll|hidden|clip/.test(style.overflowX)) {left=Math.max(left,rect.left);right=Math.min(right,rect.right);}
        if (/auto|scroll|hidden|clip/.test(style.overflowY)) {top=Math.max(top,rect.top);bottom=Math.min(bottom,rect.bottom);}
    }
    return {left,top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)};
}

async function revealHandSlot(element, signal) {
    if (!element || signal.aborted) return;
    const rect=element.getBoundingClientRect(), clip=handClip(element);
    if (rect.left>=clip.left && rect.top>=clip.top && rect.right<=clip.left+clip.width && rect.bottom<=clip.top+clip.height) return;
    await CambioPlayback.revealSlot(element,signal,{reduced:matchMedia('(prefers-reduced-motion: reduce)').matches});
}

async function rearrangeSnapHands(before, after, move, signal) {
    if (signal.aborted) return;
    const owners=[before.your_index,...before.opponents.map(p=>p.index)];
    const removed=move.attempts.filter(a=>a.correct).map(a=>a.position);
    const entries=[];
    for (const owner of owners) {
        const cards=owner===before.your_index?before.own_hand:before.opponents.find(p=>p.index===owner).cards;
        for (const from of cards.map(c=>c.position).filter(pos=>owner!==move.actor || !removed.includes(pos))) {
            const to=from;
            const source=slotElement(before,owner,from);
            if (!source) continue;
            const ghost=source.cloneNode(true);
            ghost.removeAttribute('id');ghost.removeAttribute('aria-label');ghost.removeAttribute('aria-pressed');
            ghost.setAttribute('aria-hidden','true');ghost.disabled=true;
            ghost.classList.remove('motion-source','card-selected','card-clickable');
            ghost.classList.add('motion-card','hand-slide');
            ghost.dataset.slideFrom=`${owner}:${from}`;ghost.dataset.slideTo=`${owner}:${to}`;
            entries.push({owner,to,ghost,from:source.getBoundingClientRect(),clipFrom:handClip(source)});
        }
    }
    // Reserve the complete final grid once. Pending penalties stay hidden while
    // every surviving card slides; successful-only snaps use this path too.
    renderState({...before,own_hand:after.own_hand,hand_capacity:after.hand_capacity,opponents:after.opponents,discard_top:after.discard_top});
    document.getElementById('turn-indicator').textContent=tableText('Playing move…','出牌中…');
    for (const attempt of move.attempts) {
        if (attempt.penalty_position != null) slotElement(after,move.actor,attempt.penalty_position)?.classList.add('motion-source');
    }
    for (const entry of entries) {
        entry.target=slotElement(after,entry.owner,entry.to);
        entry.clipTarget=()=>handClip(entry.target);
        entry.clipGroup=entry.target.parentElement;
        entry.target.classList.add('motion-source','hand-slide-target');
        document.body.appendChild(entry.ghost);
    }
    await CambioPlayback.slideSlots(entries,signal,{reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,skipStationary:true});
}

function moveCaption(move, before, after) {
    if (document.documentElement.lang !== 'zh') return move.caption;
    const actor = move.actor ?? before.opponents.find(p => p.name === before.current_player)?.index ?? before.your_index;
    const who = actor === before.your_index ? '你' : before.opponents.find(p => p.index === actor)?.name;
    switch (move.kind) {
        case 'draw': return who + '摸了一张牌';
        case 'discard': return who + '弃掉了刚摸的牌';
        case 'replace': return who + '换了一张手牌';
        case 'peek': return who + '查看了牌面';
        case 'swap': return who + '交换了两张牌';
        case 'keep': return who + '选择不交换';
        case 'skip': return who + '跳过了技能';
        case 'snap_attempts': return '甩牌中…';
        case 'snap': return who + '甩掉了' + move.slots.length + '张牌';
        case 'penalty': return who + '甩错了牌';
        case 'call': return (after.cambio_caller === 'You' ? '你' : after.cambio_caller) + '喊了 Cambio，进入最后一轮';
        default: return who + '结束了回合';
    }
}

async function animateMove(before, after, signal) {
    const previousHeld = document.querySelector('#prompt-text .prompt-card')?.getBoundingClientRect();
    const origin = owner => owner === before.your_index && previousHeld ? previousHeld : heldRect(before,owner);
    document.querySelectorAll('.motion-held').forEach(el => el.remove());
    const move = CambioPlayback.describeMove(before,after);
    const caption = document.getElementById('move-caption');
    caption.textContent = moveCaption(move, before, after);
    caption.classList.remove('hidden');
    document.getElementById('phase-title').textContent = tableText('On the table','牌桌动态');
    document.getElementById('prompt-text').textContent = caption.textContent;
    document.getElementById('turn-indicator').textContent = tableText('Playing move…','出牌中…');
    // A missed network revision is resynchronized, not reconstructed with
    // invented intermediate card positions. The normal stream sends every step.
    if (after.revision !== before.revision + 1) {
        caption.textContent = tableText('Catching up with the table…','正在同步牌桌…');
        await CambioPlayback.pause(600,signal);
        return;
    }
    const sources = [];
    let snapTop = null;
    const hide = el => { if (el) { el.classList.add('motion-source'); sources.push(el); } };
    const deck = document.querySelector('.deck-card').getBoundingClientRect();
    const discard = document.getElementById('discard-pile').getBoundingClientRect();
    try {
        if (move.kind === 'draw') {
            const data = move.actor === before.your_index ? after.held : null;
            const target = heldRect(before,move.actor);
            await flyCard(data,deck,target,signal);
            if (!signal.aborted) motionCard(data,target).classList.add('motion-held');
        } else if (move.kind === 'discard') {
            await flyCard(after.discard_top,origin(move.actor),discard,signal);
        } else if (move.kind === 'replace') {
            const [owner,pos] = move.slots[0];
            const old = slotElement(before,owner,pos);
            const target = old?.getBoundingClientRect();
            const from = origin(owner);
            hide(old);
            await Promise.all([
                flyCard(after.discard_top,target,discard,signal,-24),
                flyCard(owner === before.your_index ? before.held : null,from,target,signal,24)
            ]);
        } else if (move.kind === 'swap') {
            const [a,b] = move.slots;
            const left = slotElement(before,...a), right = slotElement(before,...b);
            const ra = left?.getBoundingClientRect(), rb = right?.getBoundingClientRect();
            hide(left); hide(right);
            await Promise.all([
                flyCard(observedCard(before,...a),ra,rb,signal,-30),
                flyCard(observedCard(before,...b),rb,ra,signal,30)
            ]);
        } else if (move.kind === 'snap_attempts') {
            await CambioPlayback.playSnapAttempts(move.attempts, {
                attempt: async attempt => {
                    const el = slotElement(before,move.actor,attempt.position);
                    await revealHandSlot(el,signal);
                    if (signal.aborted) return;
                    const from = el?.getBoundingClientRect() || origin(move.actor);
                    const attemptDiscard = document.getElementById('discard-pile').getBoundingClientRect();
                    if(snapTop)Object.assign(snapTop.style,{left:`${attemptDiscard.left}px`,top:`${attemptDiscard.top}px`});
                    hide(el);
                    const who = move.actor === before.your_index ? 'You' : before.opponents.find(p=>p.index===move.actor)?.name || 'Player';
                    caption.textContent = tableText(`${who}: checking against ${move.targetRank}`,
                        `正在核对${who === 'You' ? '你' : who}的牌是否与 ${move.targetRank} 匹配`);
                    await flyCard(observedCard(before,move.actor,attempt.position),from,attemptDiscard,signal,0,550);
                    if (signal.aborted) return;
                    const face = motionCard(attempt.card,attemptDiscard);
                    try {
                        caption.textContent = tableText(
                            `${attempt.card.rank} ${attempt.correct ? 'matches' : 'does not match'} ${move.targetRank}${attempt.correct ? '' : ' — returns to hand'}`,
                            `${attempt.card.rank} 与 ${move.targetRank} ${attempt.correct ? '匹配' : '不匹配，退回手牌'}`);
                        if (attempt.correct) {
                            await CambioPlayback.pause(450,signal);
                            snapTop?.remove(); snapTop=face;
                        }
                        else {
                            face.classList.add('snap-miss');
                            const frames = matchMedia('(prefers-reduced-motion: reduce)').matches ? [{opacity:1},{opacity:.45},{opacity:1}] :
                                [{transform:'translateX(0)'},{transform:'translateX(-9px)'},{transform:'translateX(9px)'},{transform:'translateX(-7px)'},{transform:'translateX(7px)'},{transform:'translateX(0)'}];
                            await runMotion(face,frames,700,signal);
                        }
                    } finally { if (!attempt.correct) face.remove(); }
                    if (!attempt.correct && !signal.aborted) {
                        await flyCard(attempt.card,attemptDiscard,from,signal,0,500);
                        el?.classList.remove('motion-source');
                    }
                },
                rearrange: async () => {
                    caption.textContent=tableText('Cards stay in their spots','其余手牌位置不变');
                    snapTop?.remove(); snapTop=null;
                    await rearrangeSnapHands(before,after,move,signal);
                    document.getElementById('turn-indicator').textContent=tableText('Playing move…','出牌中…');
                },
                penalty: async attempt => {
                    const target = slotElement(after,move.actor,attempt.penalty_position);
                    await revealHandSlot(target,signal);
                    if (signal.aborted) return;
                    caption.textContent = tableText('One unseen penalty card','罚摸一张暗牌');
                    await CambioPlayback.landPenalty({source:document.querySelector('.deck-card'), target,
                        createGhost:rect=>motionCard(null,rect),
                        reduced:matchMedia('(prefers-reduced-motion: reduce)').matches},signal);
                }
            },signal);
        } else if (move.kind === 'snap' || move.kind === 'penalty') {
            await Promise.all(move.slots.map(async slot => {
                const el = slotElement(before,...slot);
                const rect = el?.getBoundingClientRect();
                hide(el);
                await flyCard(observedCard(before,...slot),rect,discard,signal);
            }));
            const attempts=[...move.slots.map(([,position])=>({position,correct:true})),
                ...(move.penalties||[]).map(penalty_position=>({correct:false,penalty_position}))];
            await rearrangeSnapHands(before,after,{...move,attempts},signal);
            for (const position of move.penalties||[]) {
                const target=slotElement(after,move.actor,position);
                await revealHandSlot(target,signal);
                await CambioPlayback.landPenalty({source:document.querySelector('.deck-card'),target,
                    createGhost:rect=>motionCard(null,rect),
                    reduced:matchMedia('(prefers-reduced-motion: reduce)').matches},signal);
            }
        } else if (move.kind === 'peek') {
            await Promise.all(move.slots.map(async slot => {
                const el = slotElement(before,...slot);
                if (el) {
                    el.classList.add('motion-target');
                    const eye = document.createElement('span');
                    eye.className = 'motion-eye';
                    eye.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
                    el.appendChild(eye);
                    await runMotion(eye,[{opacity:0,transform:'scale(.7)'},{opacity:1,transform:'scale(1)',offset:.3},{opacity:1}],1200,signal);
                    eye.remove();
                    el.classList.remove('motion-target');
                }
            }));
        } else {
            if (move.kind === 'call') document.querySelector('.play-table').classList.add('motion-cambio');
            await CambioPlayback.pause(move.kind === 'call' ? 1500 : 650,signal);
        }
    } finally {
        snapTop?.remove();
        sources.forEach(el => el.classList.remove('motion-source'));
        document.querySelector('.play-table').classList.remove('motion-cambio');
    }
}
