const socket = io();
let room = null;
const $ = id => document.getElementById(id);
$('your-name').value = localStorage.getItem('cambio-name') || '';
function name() { const value = $('your-name').value.trim(); localStorage.setItem('cambio-name', value); return value; }
function send(event, data={}) { $('error-msg').textContent = ''; socket.emit(event, {room_code:room?.code, ...data}); }
socket.on('connect', () => {
    $('connection-status').textContent = 'Connected · Your seat stays yours';
    $('create-btn').disabled = $('join-btn').disabled = false;
    if (room || (INITIAL_ROOM && name())) send('join_room', {room_code:room?.code || INITIAL_ROOM, name:name()});
});
socket.on('disconnect', () => {
    $('connection-status').textContent = 'Connection lost · Reconnecting…';
    document.querySelectorAll('button').forEach(b => {b.disabled = true;});
    $('lobby-keep-cards-visible').disabled = true;
});
socket.on('connect_error', () => {$('connection-status').textContent = 'Unable to connect. Reload this page to try again.';});
socket.on('error', data => {$('error-msg').textContent = data.message; $('lobby-keep-cards-visible').checked = room?.next_keep_cards_visible === true; $('lobby-keep-cards-visible').disabled = !room?.is_host || !socket.connected;});
socket.on('room_joined', data => {
    room = data;
    history.replaceState({}, '', data.url);
    if (data.active) location.replace(data.url);
});
socket.on('lobby_state', data => {
    room = data;
    document.body.classList.add('seated-lobby');
    document.getElementById('lobby-title').textContent = 'Your table';
    document.querySelector('.lobby-heading p').textContent = 'Invite friends or add a bot, then deal.';
    $('lobby-visibility-control').hidden = !data.is_host;
    $('lobby-keep-cards-visible').checked = data.next_keep_cards_visible === true;
    $('lobby-keep-cards-visible').disabled = !data.is_host || !socket.connected;
    $('entry-panel').classList.add('hidden'); $('room-panel').classList.remove('hidden');
    $('invite-code').textContent = data.code;
    $('invite-link').value = location.origin + data.url;
    $('copy-link').disabled = false; $('leave-btn').disabled = false;
    $('seat-count').textContent = `${data.players.length} / 6 seats`;
    $('player-list').replaceChildren();
    data.players.forEach((p, index) => {
        const row = document.createElement('div'); row.className = 'player-item';
        const avatar = document.createElement('span'); avatar.className = 'seat-avatar'; avatar.textContent = index + 1;
        const details = document.createElement('div'); details.className = 'seat-details';
        const label = document.createElement('span'); label.className = 'player-name'; label.append(CambioPlayers.label(p.name, p.wins));
        const type = document.createElement('span'); type.className = 'player-type'; type.textContent = p.type === 'human' ? `${p.id === data.your_seat ? 'You · ' : ''}${p.host ? 'Host · ' : ''}${p.connected ? '● Connected' : '○ Reconnecting · Seat reserved'}` : `Bot · ${p.type === 'rollout_baseline' ? 'Belief Rollout' : p.type === 'distilled_student' ? 'Distilled student (experimental)' : p.type}`;
        details.append(label, type); row.append(avatar, details);
        if (data.is_host && (p.type !== 'human' || !p.connected)) {
            const remove = document.createElement('button'); remove.className = 'remove-btn'; remove.textContent = '×'; remove.setAttribute('aria-label', `Remove ${p.name}`); remove.onclick = () => send('remove_player', {player_id:p.id}); row.append(remove);
        }
        $('player-list').append(row);
    });
    $('bot-form').classList.toggle('hidden', !data.is_host);
    $('add-btn').disabled = data.players.length >= 6;
    $('start-btn').hidden = !data.is_host;
    $('start-btn').disabled = !data.can_start || data.players.some(p => !p.connected);
    $('lobby-msg').textContent = !data.is_host ? 'The host will deal when everyone is ready.' : data.players.length < 2 ? 'Invite a friend or add a bot to start.' : data.players.some(p => !p.connected) ? 'Waiting for your friends to reconnect.' : `${data.players.length} players ready. Let’s play.`;
});
socket.on('game_started', data => {location.href = data.url;});
$('create-btn').onclick = () => send('create_room', {name:name()});
$('join-form').onsubmit = event => {event.preventDefault(); send('join_room', {room_code:$('room-code').value.trim().toUpperCase(), name:name()});};
$('bot-form').onsubmit = event => {event.preventDefault(); send('add_player', {name:$('player-name').value.trim(), type:$('player-type').value});};
$('start-btn').onclick = () => send('start_game');
$('copy-link').onclick = async () => {
    try { await navigator.clipboard.writeText($('invite-link').value); $('copy-link').textContent = 'Copied!'; }
    catch { $('invite-link').select(); $('copy-link').textContent = 'Select & copy'; }
    setTimeout(() => {$('copy-link').textContent = 'Copy link';}, 2500);
};

socket.on('seat_left', () => {location.href = '/';});
$('leave-btn').onclick = () => send('leave_table');

let lobbyRecoveryRefresh = null;
socket.on('recovery_state', data => {
    clearTimeout(lobbyRecoveryRefresh);
    const box = $('lobby-recovery');
    if (!box) return;
    box.replaceChildren();
    if (!room || room.is_host || data.active) return;
    const away = data.disconnected.find(p => p.id === data.host_seat);
    if (!away) return;
    if (away.seconds_remaining > 0) {
        box.textContent = `Host disconnected. Hosting recovery unlocks in ${away.seconds_remaining}s.`;
        lobbyRecoveryRefresh = setTimeout(() => {
            if (socket.connected) send('get_recovery_state');
        }, away.seconds_remaining * 1000 + 150);
    } else {
        box.textContent = 'The host is still disconnected. You may choose to host this table.';
        const button = document.createElement('button');
        button.className = 'btn btn-secondary'; button.textContent = 'Take over hosting';
        button.onclick = () => send('claim_host', {round_id:data.round_id});
        box.append(button);
    }
});

$('player-type').addEventListener('change', () => {
    const note = $('student-note');
    if (note) note.hidden = $('player-type').value !== 'distilled_student';
});

$('lobby-keep-cards-visible').addEventListener('change', () => {
    $('lobby-keep-cards-visible').disabled = true;
    send('set_card_visibility', {keep_cards_visible:$('lobby-keep-cards-visible').checked});
});
