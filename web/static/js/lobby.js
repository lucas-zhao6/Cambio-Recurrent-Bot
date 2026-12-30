const socket = io();
const $ = id => document.getElementById(id);
const body = document.body;
let room = null;
let pending = null;
let resuming = false;
let lobbyRecoveryRefresh = null;
let copyTimer = null;

// The hidden text sizes each native editor in the same font as its nameplate.
function fitName(input) {
    input.previousElementSibling.textContent = input.value || input.placeholder || '\u200b';
}

// A name is a convenience. Only the server can say that this browser has a seat.
try { $('your-name').value = localStorage.getItem('cambio-name') || ''; } catch {}
fitName($('your-name'));
$('your-name').oninput = () => fitName($('your-name'));
$('your-name').onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || body.dataset.view !== 'code') return;
    if ($('your-name').value.trim() && $('room-code').value.length < 6) {
        event.preventDefault();
        $('room-code').focus();
    }
};
if (body.dataset.view === 'invite') $('your-name').select();

// The hand mirrors one field, including its native range selection and caret.
function setupCodeHand(input) {
    const cards = [...input.previousElementSibling.children];
    function paint() {
        const focused = document.activeElement === input;
        const {selectionStart:start, selectionEnd:end} = input;
        // Anchor each insertion point to a card, including the end of a full hand.
        const current = focused && start === end ? Math.min(start, cards.length - 1) : -1;
        cards.forEach((card, i) => {
            const letter = input.value[i]?.toUpperCase() || '';
            if (card.textContent !== letter) card.textContent = letter;
            card.classList.toggle('selected', focused && i >= start && i < end);
            card.classList.toggle('current', i === current);
            card.classList.toggle('at-end', i === current && start === cards.length);
        });
    }
    input.onfocus = input.onblur = paint;
    document.addEventListener('selectionchange', () => {
        if (document.activeElement === input) paint();
    });
    input.oninput = () => {
        const clean = input.value.replace(/[^a-z0-9]/gi, '');
        if (clean !== input.value) {
            const pos = input.value.slice(0, input.selectionStart).replace(/[^a-z0-9]/gi, '').length;
            input.value = clean;
            input.setSelectionRange(pos, pos);
        }
        paint();
    };
    input.onclick = event => {
        if (!event.detail || event.shiftKey || input.selectionStart !== input.selectionEnd) return;
        // Tapping a filled card selects it for replacement, even in a full hand.
        const i = Math.floor(event.offsetX * cards.length / input.clientWidth);
        if (i >= 0 && i < input.value.length) input.setSelectionRange(i, i + 1);
        paint();
    };
    input.onpaste = event => {
        const text = event.clipboardData.getData('text').trim();
        const code = text.match(/\/room\/([a-z0-9]{6})\/?(?:[?#].*)?$/i)?.[1] || text.replace(/[\s-]/g, '');
        // Keep partial pastes native. A complete code replaces the entire hand.
        if (/^[a-z0-9]{1,5}$/i.test(text)) return;
        event.preventDefault();
        if (!/^[a-z0-9]{6}$/i.test(code)) {
            $('error-msg').textContent = 'Paste a six-character code or a table link.';
            return;
        }
        input.setRangeText(code.toUpperCase(), 0, input.value.length, 'end');
        input.dispatchEvent(new Event('input', {bubbles:true}));
    };
    paint();
}
if ($('room-code')) setupCodeHand($('room-code'));

function updateControls() {
    const busy = !!pending || !socket.connected;
    const named = !!$('your-name').value.trim();
    if ($('create-btn')) $('create-btn').disabled = busy || !named || body.dataset.view !== 'create';
    $('join-btn').disabled = busy || !named || body.dataset.view === 'create' ||
        (body.dataset.view === 'code' && $('room-code').value.trim().length !== 6);
    $('open-bot').disabled = $('leave-btn').disabled = $('confirm-end').disabled = busy;
    $('add-btn').disabled = busy || !$('player-name').value.trim() || room?.players.length >= 6;
    $('start-btn').disabled = busy || botDialog.open || !room?.can_start || room.players.some(p => !p.connected);
    $('open-bot').setAttribute('aria-expanded', String(botDialog.open));
    $('open-bot').firstElementChild.hidden = botDialog.open;
    $('open-bot').lastElementChild.hidden = !botDialog.open;
    for (const control of botDialog.querySelectorAll('button:not(#add-btn),select,input')) control.disabled = pending === 'add_player';
    $('lobby-keep-cards-visible').disabled = busy || !room?.is_host;
    document.querySelectorAll('.remove-btn, #lobby-recovery button').forEach(btn => btn.disabled = busy);
    document.querySelectorAll('#player-list .name-field').forEach(field => field.disabled = !socket.connected);
}

function send(event, data = {}) {
    if (!socket.connected || pending) return;
    $('bot-error').textContent = $('error-msg').textContent = '';
    pending = event;
    updateControls();
    socket.emit(event, {room_code:room?.code, ...data}, () => {
        pending = null;
        updateControls();
        if (event === 'add_player') {
            if ($('bot-error').textContent && botDialog.open) botName.focus();
            else if (document.activeElement === body) ($('open-bot').hidden ? $('table-title') : $('open-bot')).focus({preventScroll:true});
        }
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
    const first = joining && $('your-name').value.trim() ? $('room-code') : $('your-name');
    first.focus();
    first.select();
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
    pending = null;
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
});
socket.on('game_started', data => location.replace(data.url));
socket.on('seat_left', () => location.replace('/'));

// Keep portraits and positions stable through presence and settings updates.
const places = Array.from($('player-list').children);
const projectors = places.map(place => new SeatProjector(place.querySelector('.projector')));
const botStyles = Object.fromEntries([...$('player-type').options].map(option => [option.value, option.label]));
const botDialog = $('bot-dialog');
const compactBot = matchMedia('(max-width: 760px), (max-height: 510px)');
const mobilePreview = new SeatProjector(botDialog.querySelector('.projector'));
const botName = $('player-name');
const botType = $('player-type');
const styleName = type => botStyles[type].split(' · ')[0].replace(/^Base \((.+)\)$/, '$1');

function editableName(player) {
    const label = document.createElement('span');
    label.className = 'player-name name-editor';
    label.title = player.name + ' · Click to edit';
    const measure = document.createElement('span');
    measure.setAttribute('aria-hidden', 'true');
    const input = document.createElement('input');
    input.className = 'name-field';
    input.dir = 'auto';
    input.maxLength = 20;
    input.enterKeyHint = 'done';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', player.type === 'human' ? 'Your name' : 'Bot name, ' + player.name);
    label.append(measure, input);

    function display(value) {
        input.value = value;
        fitName(input);
    }
    display(player.name);

    function problem(name) {
        if (!name) return 'Enter a name.';
        if (room.players.some(p => p.id !== player.id && p.name === name)) return 'That name is taken.';
        return '';
    }

    input.onfocus = () => {
        $('error-msg').textContent = '';
        input.select();
    };
    input.oninput = () => {
        fitName(input);
        input.setCustomValidity('');
    };
    input.onkeydown = event => {
        if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
        event.preventDefault();
        if (event.key === 'Escape') input.value = player.name;
        else {
            input.setCustomValidity(problem(input.value.trim()));
            if (!input.reportValidity()) return;
        }
        input.blur();
    };
    input.onblur = () => {
        if (input.readOnly) return; // A save is already in flight.
        // A newer update from another tab may already have replaced this seat.
        const current = room.players.find(p => p.id === player.id);
        if (!current?.can_rename || current.name !== player.name) return;
        const name = input.value.trim();
        input.setCustomValidity('');
        if (!name || name === player.name || !socket.connected) return display(player.name);
        const error = problem(name);
        if (error) {
            $('error-msg').textContent = error;
            return display(player.name);
        }
        // Show the edit while waiting for the server, without blocking the next click.
        display(name);
        input.readOnly = true;
        socket.timeout(8000).emit('rename_player', {room_code:room.code, player_id:player.id, name}, (error, saved) => {
            input.readOnly = false;
            if (error || !saved) display(player.name);
            if (error && input.isConnected) $('error-msg').textContent = 'Could not save the name. Try again.';
        });
    };
    return label;
}

function seatPlayer(place, player, data) {
    const isSelf = player.id === data.your_seat;
    const bot = player.type !== 'human';
    const removable = data.is_host && (bot || !player.connected);
    const status = [isSelf && 'You', player.host && 'Host', bot && 'Bot',
        !player.connected && 'Reconnecting'].filter(Boolean);
    const key = JSON.stringify([player.id, player.name, player.type, player.wins, status, removable, player.can_rename]);
    if (place.dataset.key === key) return;
    place.dataset.key = key;
    place.classList.toggle('self', isSelf);
    place.classList.toggle('away', !player.connected);
    if (isSelf) {
        try { localStorage.setItem('cambio-name', player.name); } catch {}
    }
    const name = player.can_rename ? editableName(player) : document.createElement('bdi');
    if (!player.can_rename) {
        name.className = 'player-name';
        name.textContent = name.title = player.name;
    }
    const details = document.createElement('span');
    details.className = 'player-info';
    details.textContent = status.join(' · ');
    if (bot) {
        const style = document.createElement('span');
        style.className = 'bot-style';
        style.textContent = ' · ' + styleName(player.type);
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

function renderSeats(data) {
    // The server fills the first unused portrait. The draft is local and
    // participates in the same seat rotation without reserving a player.
    const seats = Array(places.length).fill(null);
    for (const player of data.players) seats[player.portrait] = player;
    const portrait = seats.indexOf(null);
    const self = seats.findIndex(p => p?.id === data.your_seat);
    [seats[0], seats[self]] = [seats[self], seats[0]];
    // If the original host left, portrait zero appears in the viewer's old spot.
    const draft = !botDialog.open ? -1 : portrait === 0 ? self : portrait;
    const inline = draft >= 0 && !compactBot.matches;
    mobilePreview.set(draft >= 0 && !inline ? portrait : null);
    places.forEach((place, i) => {
        const p = seats[i];
        projectors[i].set(inline && i === draft ? portrait : p?.portrait, i === 0);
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
    if (inline) positionBot(places[draft]);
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
    // The room update precedes the acknowledgement. Never light a second draft.
    if (!data.is_host || full || (pending === 'add_player' &&
        data.players.some(p => p.type === botType.value && p.name === botName.value.trim()))) botDialog.close();
    renderSeats(data);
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
    if (!data.is_host) $('end-dialog').close();
    const host = data.players.find(p => p.host);
    $('lobby-msg').textContent = !data.is_host ? 'Waiting for ' + host.name + ' to deal…'
        : data.players.length < 2 ? 'Invite a friend or add a bot to start.'
        : data.players.some(p => !p.connected) ? 'Waiting for friends to reconnect.' : '';
    updateControls();
    if (arriving) $('table-title').focus({preventScroll:true});
});

function positionBot(place) {
    const style = getComputedStyle(place);
    botDialog.style.setProperty('--x', style.getPropertyValue('--x'));
    botDialog.style.setProperty('--y', style.getPropertyValue('--y'));
    const box = place.getBoundingClientRect();
    const table = $('table-scene').getBoundingClientRect();
    const center = box.left + box.width / 2;
    const offset = center - (table.left + table.width / 2);
    const gap = Math.max(54, box.height * .45);
    // Prefer the outer edge. When neither side is clear, borrow the center
    // of the felt for the picker alone. The name stays on the projector.
    const outside = Math.min(center, innerWidth - center) >= gap + 218;
    const middle = Math.abs(offset) < 1;
    const left = middle ? center + gap + 210 > $('connection-status').getBoundingClientRect().left
        : outside ? offset < 0 : offset > 0;
    botDialog.classList.toggle('menu-left', left);
    if (middle) {
        botDialog.dataset.placement = table.width < 815 && innerWidth < 1024 ? 'center' : 'side';
    } else if (outside) {
        botDialog.dataset.placement = 'side';
    } else {
        const lower = box.top > table.top;
        const neighbor = places[lower ? 0 : 1].querySelector('.player-name');
        const clearance = Math.max(75, (neighbor?.offsetWidth || 0) / 2 + 12);
        botDialog.dataset.placement = Math.abs(offset) - gap < 178 + clearance ? 'center' : lower ? 'lower' : 'upper';
    }
    // Short windows can put the outer seats next to the top bar.
    const header = document.querySelector('.topbar').getBoundingClientRect();
    const floor = !middle && outside ? header.bottom - table.top + 74 : -30;
    botDialog.style.setProperty('--menu-floor', floor + 'px');
}

function showBotStyle() {
    const name = styleName(botType.value);
    $('bot-style-name').textContent = name[0].toUpperCase() + name.slice(1);
    const stars = parseInt(botStyles[botType.value].split(' · ')[1], 10);
    botDialog.querySelectorAll('.bot-stars .icon').forEach((star,i) => star.classList.toggle('lit', i < stars));
}
function stepBot(direction) {
    botType.selectedIndex = (botType.selectedIndex + direction + botType.length) % botType.length;
    showBotStyle();
}
$('prev-bot').onclick = () => stepBot(-1);
$('next-bot').onclick = () => stepBot(1);
botType.onchange = showBotStyle;
botName.oninput = () => {
    fitName(botName);
    $('bot-error').textContent = '';
    updateControls();
};
function showBotEditor() {
    if (compactBot.matches) botDialog.showModal();
    else botDialog.show();
    renderSeats(room);
    updateControls();
}
compactBot.addEventListener('change', () => {
    if (!botDialog.open) return;
    // Switch presentation on rotation without clearing the name or style.
    botDialog.close();
    showBotEditor();
});
const botLayout = new ResizeObserver(() => {
    if (botDialog.open && !compactBot.matches) renderSeats(room);
});
botLayout.observe($('table-scene'));
botLayout.observe(document.documentElement);
botDialog.onclose = () => {
    if (botDialog.open) return;
    renderSeats(room);
    updateControls();
};
botDialog.oncancel = event => {
    if (pending === 'add_player') event.preventDefault();
};
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && !event.target.closest('option') && botDialog.open && !compactBot.matches &&
        pending !== 'add_player' && !document.querySelector('dialog:modal')) botDialog.close();
});
document.addEventListener('click', event => {
    if (!botDialog.open || pending === 'add_player' || $('open-bot').contains(event.target)) return;
    if (event.target.matches('.draft-seat, .draft-seat .projector')) {
        botName.focus();
        botName.select();
        return;
    }
    if (!botDialog.contains(event.target) || event.target === botDialog) botDialog.close();
});
$('open-bot').onclick = () => {
    if (botDialog.open) return botDialog.close();
    const taken = room.players.map(p => p.name.toLowerCase());
    botName.value = ['Robin', 'Pip', 'Clover', 'Sunny', 'Ash', 'Maple'].find(n => !taken.includes(n.toLowerCase()));
    botName.oninput();
    showBotStyle();
    showBotEditor();
    botName.focus({preventScroll:true});
    botName.select();
};
$('bot-form').onsubmit = event => {
    event.preventDefault();
    const name = botName.value.trim();
    if (!name) return;
    if (room.players.some(p => p.name === name)) {
        $('bot-error').textContent = 'That name is taken.';
        botName.select();
        return;
    }
    send('add_player', {name, type:botType.value});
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
