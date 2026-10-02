/* Public connection/control state only; never infer the engine's private actor. */
let recoveryState = null;
let recoveryReceivedAt = 0;
let recoveryRefresh = null;
const recoveryPanel = document.getElementById('recovery-panel');

function sendRecovery(event, extra={}) {
    if (!socket.connected || !recoveryState) return;
    document.getElementById('table-error').textContent = '';
    recoveryPanel.querySelectorAll('button').forEach(b => {b.disabled = true;});
    socket.emit(event, {room_code:ROOM_CODE, round_id:recoveryState.round_id, ...extra});
    // A rejected action still restores controls from authoritative public state.
    socket.emit('get_recovery_state', {room_code:ROOM_CODE});
}

function renderRecovery() {
    recoveryPanel.replaceChildren();
    if (!recoveryState) return;
    const data = recoveryState;
    roomHost = data.host_seat === PLAYER_ID;
    document.getElementById('host-result-note').hidden = roomHost;
    document.querySelectorAll('.go-buttons button').forEach(b => {b.hidden = !roomHost;});
    coveredSeats = new Set(data.disconnected.filter(p => p.covered).map(p => p.id));
    renderPresence();
    const active = data.active && currentState?.phase !== 'over';
    const visible = !!data.bot_error || data.disconnected.length > 0 || !!data.notice;
    recoveryPanel.classList.toggle('hidden', !visible);
    if (!visible) return;
    const heading = document.createElement('h2'); heading.textContent = data.bot_error ? 'Automated play paused' : 'Keep the table moving';
    recoveryPanel.append(heading);
    const line = text => {const p = document.createElement('p'); p.textContent = text; recoveryPanel.append(p); return p;};
    const button = (label,event,payload) => {
        const b = document.createElement('button'); b.className = 'btn btn-secondary'; b.textContent = label;
        b.disabled = !socket.connected; b.onclick = () => sendRecovery(event,payload); recoveryPanel.append(b);
    };
    if (data.bot_error && active) {
        line(data.bot_error.message + (roomHost ? ' Choose how to continue.' : ' The host can retry or enable quick bots.'));
        if (roomHost) {
            button('Retry bot', 'recover_bot', {error_id:data.bot_error.id, mode:'retry'});
            button('Use quick bots this round', 'recover_bot', {error_id:data.bot_error.id, mode:'quick_bots'});
        }
    }
    for (const player of data.disconnected) {
        if (player.covered) {line(`A temporary bot covers ${player.name}. Their seat returns to them when they reconnect.`); continue;}
        if (player.seconds_remaining > 0) {
            const p = line(`${player.name} disconnected · `);
            const clock = document.createElement('span'); clock.dataset.remaining = player.seconds_remaining;
            clock.textContent = `${player.seconds_remaining}s to reconnect before recovery options unlock.`; p.append(clock);
        } else {
            line(`${player.name} is still disconnected. Their hand remains private and their seat is reserved.`);
            if (roomHost && active) button(`Cover ${player.name} with a bot`, 'cover_disconnected', {player_id:player.id});
        }
    }
    const hostAway = data.disconnected.find(p => p.id === data.host_seat);
    if (!roomHost && hostAway && hostAway.seconds_remaining === 0) {
        button('Take over hosting', 'claim_host', {});
    }
    if (data.notice) {const p = line(data.notice); p.className = 'recovery-notice';}
}

socket.on('recovery_state', data => {
    recoveryState = data; recoveryReceivedAt = performance.now();
    clearTimeout(recoveryRefresh);
    const waiting = data.disconnected.map(p => p.seconds_remaining).filter(n => n > 0);
    if (waiting.length) recoveryRefresh = setTimeout(() => {
        if (socket.connected) socket.emit('get_recovery_state', {room_code:ROOM_CODE});
    }, Math.min(...waiting) * 1000 + 150);
    renderRecovery();
});
socket.on('disconnect', () => {clearTimeout(recoveryRefresh); renderRecovery();});
socket.on('house_state', state => {if (state.phase === 'over') renderRecovery();});
const recoveryTicker=setInterval(() => {
    const elapsed = Math.floor((performance.now() - recoveryReceivedAt) / 1000);
    recoveryPanel.querySelectorAll('[data-remaining]').forEach(clock => {
        const remaining = Math.max(0, Number(clock.dataset.remaining) - elapsed);
        clock.textContent = remaining ? `${remaining}s to reconnect before recovery options unlock.` : 'Checking recovery options…';
    });
}, 1000);
// Recover the initial status even if this script loaded after the first snapshot.
let requestedRecoverySnapshot = false;
function requestInitialRecovery() {
    if (socket.connected && !requestedRecoverySnapshot) {
        requestedRecoverySnapshot = true;
        socket.emit('get_recovery_state', {room_code:ROOM_CODE});
    }
}
socket.on('house_state', requestInitialRecovery);
socket.on('connect', () => {requestedRecoverySnapshot = false;});
if (currentState) requestInitialRecovery();
