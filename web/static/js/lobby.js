const socket = io();
const $ = id => document.getElementById(id);
const body = document.body;
let room = null;
let pending = false;
let resuming = false;
let lobbyRecoveryRefresh = null;
let copyTimer = null;

// A name is a convenience. Only the server can say that this browser has a seat.
try { $('your-name').value = localStorage.getItem('cambio-name') || ''; } catch {}
if (body.dataset.view === 'invite') $('your-name').select();

function updateControls() {
    const busy = pending || !socket.connected;
    const named = !!$('your-name').value.trim();
    if ($('create-btn')) $('create-btn').disabled = busy || !named || body.dataset.view !== 'create';
    $('join-btn').disabled = busy || !named || body.dataset.view === 'create' ||
        (body.dataset.view === 'code' && $('room-code').value.trim().length !== 6);
    $('open-bot').disabled = $('leave-btn').disabled = $('confirm-end').disabled = busy;
    $('add-btn').disabled = busy || !$('player-name').value.trim() || room?.players.length >= 6;
    $('start-btn').disabled = busy || !room?.can_start || room.players.some(p => !p.connected);
    $('lobby-keep-cards-visible').disabled = busy || !room?.is_host;
    document.querySelectorAll('.remove-btn, #lobby-recovery button').forEach(btn => btn.disabled = busy);
}

function send(event, data = {}) {
    if (!socket.connected || pending) return;
    $('bot-error').textContent = $('error-msg').textContent = '';
    pending = true;
    updateControls();
    socket.emit(event, {room_code:room?.code, ...data}, () => {
        pending = false;
        if (event === 'add_player' && !$('bot-error').textContent) $('bot-dialog').close();
        updateControls();
    });
}

$('entry-panel').oninput = () => {
    $('error-msg').textContent = '';
    updateControls();
};
function chooseEntry(joining) {
    body.dataset.view = joining ? 'code' : 'create';
    $('error-msg').textContent = '';
    $('entry-panel').hidden = $('exit-invite').hidden = false;
    $('start-menu').hidden = true;
    $('create-btn').type = joining ? 'button' : 'submit';
    $('create-btn').hidden = joining;
    $('code-field').hidden = $('join-btn').hidden = $('room-code').disabled = !joining;
    $('room-code').required = joining;
    $('your-name').enterKeyHint = joining ? 'next' : 'go';
    updateControls();
    (joining && $('your-name').value.trim() ? $('room-code') : $('your-name')).focus();
}
$('show-create')?.addEventListener('click', () => chooseEntry(false));
$('use-code')?.addEventListener('click', () => chooseEntry(true));
document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.isComposing || document.querySelector('dialog[open]')) return;
    if (['create','code'].includes(body.dataset.view)) $('exit-invite').click();
});
$('entry-panel').onsubmit = event => {
    event.preventDefault();
    const name = $('your-name').value.trim();
    if (!name) return $('your-name').focus();
    const view = body.dataset.view;
    if (view === 'create') send('create_room', {name});
    if (view === 'invite') send('join_room', {room_code:INITIAL_ROOM, name});
    if (view === 'code') {
        const code = $('room-code').value.trim().toUpperCase();
        if (code.length === 6) send('join_room', {room_code:code, name});
    }
};

socket.on('connect', () => {
    $('connection-status').textContent = 'Connected';
    body.classList.add('connected');
    resuming = !!room || body.dataset.view === 'resume';
    if (resuming) {
        // No name on resume. A released seat must not be silently reclaimed.
        send('join_room', {room_code:room?.code || INITIAL_ROOM});
    }
    updateControls();
});
function disconnected(message) {
    body.classList.remove('connected');
    $('connection-status').textContent = message;
    pending = false;
    clearTimeout(lobbyRecoveryRefresh);
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    updateControls();
}
socket.on('disconnect', () => disconnected('Reconnecting…'));
socket.on('connect_error', () => disconnected('Offline · Retrying…'));
socket.on('error', data => {
    if (resuming) {
        location.reload();
        return;
    }
    if ($('end-dialog').open) $('end-dialog').close();
    $($('bot-dialog').open ? 'bot-error' : 'error-msg').textContent = data.message;
    $('lobby-keep-cards-visible').checked = room?.next_keep_cards_visible === true;
    updateControls();
});
socket.on('room_joined', data => {
    resuming = false;
    room = data;
    history.replaceState({}, '', data.url);
    if (data.active) return location.replace(data.url);
    const player = data.players.find(p => p.id === data.your_seat);
    try { localStorage.setItem('cambio-name', player.name); } catch {}
});
socket.on('game_started', data => location.replace(data.url));
socket.on('seat_left', () => location.replace('/'));

// Keep portraits and positions stable through presence and settings updates.
const places = Array.from($('player-list').children);
const projectors = places.map(place => new SeatProjector(place.querySelector('.projector')));
const botStyles = Object.fromEntries([...$('player-type').options].map(option => [option.value, option.label]));

function seatPlayer(place, player, data) {
    const isSelf = player.id === data.your_seat;
    const bot = player.type !== 'human';
    const removable = data.is_host && (bot || !player.connected);
    const status = [isSelf && 'You', player.host && 'Host', bot && 'Bot',
        !player.connected && 'Reconnecting'].filter(Boolean);
    const key = JSON.stringify([player.id, player.name, player.type, player.wins, status, removable]);
    if (place.dataset.key === key) return;
    place.dataset.key = key;
    place.classList.toggle('self', isSelf);
    place.classList.toggle('away', !player.connected);
    const name = document.createElement('bdi');
    name.className = 'player-name';
    name.textContent = name.title = player.name;
    const details = document.createElement('span');
    details.className = 'player-info';
    details.textContent = status.join(' · ');
    if (bot) {
        const style = document.createElement('span');
        style.className = 'bot-style';
        style.textContent = ' · ' + botStyles[player.type].split(' · ')[0].replace(/^Base \((.+)\)$/, '$1');
        details.append(style);
    }
    if (player.wins) details.append((status.length ? ' · ' : '') + CambioPlayers.wins(player.wins));
    details.title = details.textContent;
    const label = place.querySelector('.seat-label');
    label.replaceChildren(name, details);
    if (removable) {
        const remove = document.createElement('button');
        remove.className = 'remove-btn';
        remove.setAttribute('aria-label', 'Remove ' + player.name);
        remove.innerHTML = '<svg aria-hidden="true" class="icon"><use href="#close-icon"/></svg>';
        remove.onclick = () => send('remove_player', {player_id:player.id});
        label.append(remove);
    }
}

socket.on('lobby_state', data => {
    if (data.active) return;
    const arriving = body.dataset.view !== 'seated';
    const full = data.players.length === places.length;
    room = data;
    body.dataset.view = 'seated';
    $('entry-panel').hidden = $('exit-invite').hidden = true;
    if (arriving) $('room-panel').append($('error-msg'));
    $('share').hidden = $('room-panel').hidden = $('leave-btn').hidden = $('link-details').hidden = false;
    $('invite-code').textContent = data.code;
    $('invite-link').value = location.origin + data.url;
    document.title = 'Table ' + data.code + ' · Cambio';
    $('seat-count').textContent = data.players.length + ' of 6 seats filled';
    $('player-list').removeAttribute('aria-hidden');
    // The viewer always sits at the near edge. These positions are visual only.
    const seats = [];
    for (const player of data.players) seats[player.portrait] = player;
    const self = seats.findIndex(p => p?.id === data.your_seat);
    [seats[0], seats[self]] = [seats[self], seats[0]];
    places.forEach((place, i) => {
        const p = seats[i];
        projectors[i].set(p, i === 0);
        if (p) {
            place.removeAttribute('aria-hidden');
            seatPlayer(place, p, data);
        } else {
            place.setAttribute('aria-hidden', 'true');
            if (place.dataset.key) {
                delete place.dataset.key;
                place.className = 'place';
                place.querySelector('.seat-label').replaceChildren();
            }
        }
    });
    // The help view gives narrow screens access to unabridged names and bot ratings.
    $('seat-details').replaceChildren(...data.players.map(p => {
        const row = document.createElement('li');
        const role = p.type === 'human' ? (p.host ? 'Host' : 'Player') : botStyles[p.type];
        row.append(CambioPlayers.label(p.name, p.wins), document.createElement('br'), role);
        return row;
    }));
    $('host-actions').hidden = $('lobby-visibility-control').hidden = !data.is_host;
    $('lobby-keep-cards-visible').checked = data.next_keep_cards_visible === true;
    $('open-bot').hidden = full;
    if (!data.is_host || full) $('bot-dialog').close();
    if (!data.is_host) $('end-dialog').close();
    const host = data.players.find(p => p.host);
    $('lobby-msg').textContent = !data.is_host ? 'Waiting for ' + host.name + ' to deal…'
        : data.players.length < 2 ? 'Invite a friend or add a bot to start.'
        : data.players.some(p => !p.connected) ? 'Waiting for friends to reconnect.' : '';
    updateControls();
    if (arriving) $('table-title').focus({preventScroll:true});
});

$('open-bot').onclick = () => {
    const taken = room.players.map(p => p.name.toLowerCase());
    $('player-name').value = ['Robin', 'Pip', 'Clover', 'Sunny', 'Ash', 'Maple'].find(n => !taken.includes(n.toLowerCase()));
    $('bot-error').textContent = '';
    updateControls();
    $('bot-dialog').showModal();
    $('player-name').select();
};
$('player-name').oninput = updateControls;
$('bot-form').onsubmit = event => {
    event.preventDefault();
    const name = $('player-name').value.trim();
    if (!name) return;
    send('add_player', {name, type:$('player-type').value});
};
$('start-btn').onclick = () => send('start_game');
$('leave-btn').onclick = () => room.is_host ? $('end-dialog').showModal() : send('leave_table');
$('confirm-end').onclick = () => send('leave_table');
$('help-btn').onclick = () => $('help-dialog').showModal();
document.querySelectorAll('.close').forEach(b => b.onclick = () => b.closest('dialog').close());
$('copy-link').onclick = async () => {
    try {
        await navigator.clipboard.writeText($('invite-link').value);
        const label = $('copy-link').querySelector('span');
        label.textContent = 'Link copied!';
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => label.textContent = 'Copy invite link', 2200);
    } catch {
        $('link-details').open = true;
        $('help-dialog').showModal();
        $('invite-link').focus();
        $('invite-link').select();
    }
};
$('lobby-keep-cards-visible').onchange = event => {
    send('set_card_visibility', {keep_cards_visible:event.target.checked});
};

socket.on('recovery_state', data => {
    clearTimeout(lobbyRecoveryRefresh);
    const box = $('lobby-recovery');
    box.replaceChildren();
    if (!room || room.is_host || data.active) return;
    const away = data.disconnected.find(p => p.id === data.host_seat);
    if (!away) return;
    $('lobby-msg').textContent = '';
    if (away.seconds_remaining > 0) {
        box.textContent = 'Host disconnected. You can take over in ' + away.seconds_remaining + 's.';
        lobbyRecoveryRefresh = setTimeout(() => {
            if (socket.connected) socket.emit('get_recovery_state', {room_code:room.code});
        }, away.seconds_remaining * 1000 + 150);
    } else {
        box.textContent = 'Host disconnected. ';
        const button = document.createElement('button');
        button.className = 'btn btn-secondary';
        button.textContent = 'Take over hosting';
        button.onclick = () => send('claim_host', {round_id:data.round_id});
        box.append(button);
    }
});
