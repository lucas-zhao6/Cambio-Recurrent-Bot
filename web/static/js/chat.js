/* Plain text only. Chat state never enters the game renderer or bot inputs. */
(() => {
    const $ = id => document.getElementById(id);
    const panel = $('chat-panel'), toggle = $('chat-toggle'), list = $('chat-messages');
    const input = $('chat-input'), send = $('chat-send'), status = $('chat-status');
    const messages = new Map();
    const readKey = `cambio-chat-read:${ROOM_CODE}:${PLAYER_ID}`;
    let lastRead = 0, ready = false, sending = false, attempt = null, historyRequested = false;
    try {lastRead = Number(sessionStorage.getItem(readKey)) || 0;} catch {}
    const isOpen = () => !panel.hidden;
    function markRead() {
        if (messages.size) lastRead = Math.max(lastRead, ...messages.keys());
        try {sessionStorage.setItem(readKey, String(lastRead));} catch {}
    }
    function updateUnread() {
        const count = [...messages.values()].filter(m => m.id > lastRead && m.sender_id !== PLAYER_ID).length;
        $('chat-unread').hidden = count === 0;
        $('chat-unread').textContent = count > 99 ? '99+' : String(count);
        $('chat-unread').setAttribute('aria-label', `${count} unread messages`);
    }
    function controls() {
        input.disabled = !ready || !socket.connected;
        send.disabled = input.disabled || sending || !input.value.trim();
        $('chat-count').textContent = `${input.value.length}/500`;
    }
    function render() {
        const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
        const oldTop = list.scrollTop;
        for (const row of list.querySelectorAll('.chat-message')) {
            if (!messages.has(Number(row.dataset.messageId))) row.remove();
        }
        if (messages.size) list.querySelector('.chat-empty')?.remove();
        for (const message of [...messages.values()].sort((a,b) => a.id - b.id)) {
            if (list.querySelector(`[data-message-id="${message.id}"]`)) continue;
            const row = document.createElement('article'); row.className = 'chat-message'; row.dataset.messageId = message.id;
            if (message.sender_id === PLAYER_ID) row.classList.add('chat-own');
            if (message.system === true) row.classList.add('chat-system');
            const meta = document.createElement('div'); meta.className = 'chat-meta';
            const author = document.createElement('bdi'); author.className = 'chat-author'; author.textContent = message.sender_name + (message.sender_id === PLAYER_ID ? ' (you)' : '');
            const clock = document.createElement('time'); clock.dateTime = message.sent_at;
            const date = new Date(message.sent_at);
            clock.textContent = date.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}); clock.title = date.toLocaleString();
            const text = document.createElement('p'); text.className = 'chat-text'; text.textContent = message.text;
            meta.append(author,clock); row.append(meta,text);
            const next = [...list.querySelectorAll('.chat-message')].find(r => Number(r.dataset.messageId) > message.id);
            list.insertBefore(row,next || null);
        }
        if (!messages.size && !list.querySelector('.chat-empty')) {const p = document.createElement('p'); p.className = 'chat-empty'; p.textContent = 'No messages yet. Say hello.'; list.append(p);}
        if (isOpen()) {markRead(); if (nearBottom) list.scrollTop = list.scrollHeight; else list.scrollTop = oldTop;}
        updateUnread();
    }
    function receive(batch) {
        for (const message of batch) messages.set(message.id, message);
        for (const id of [...messages.keys()].sort((a,b) => a-b).slice(0,Math.max(0,messages.size-100))) messages.delete(id);
        render();
    }
    function requestHistory() {
        if (!socket.connected || historyRequested) return;
        historyRequested = true;
        socket.emit('get_chat_history', {room_code:ROOM_CODE});
    }
    toggle.onclick = () => {
        panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(isOpen()));
        list.setAttribute('aria-live', isOpen() ? 'polite' : 'off');
        if (isOpen()) {markRead(); updateUnread(); list.scrollTop = list.scrollHeight; if (ready && !document.body.classList.contains('mobile-table-preview')) input.focus();}
    };
    input.addEventListener('input', controls);
    input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {event.preventDefault(); $('chat-form').requestSubmit();}
        if (event.key === 'Escape') {panel.hidden = true; toggle.setAttribute('aria-expanded','false'); list.setAttribute('aria-live','off'); toggle.focus();}
    });
    $('chat-form').onsubmit = event => {
        event.preventDefault();
        if (!ready || !socket.connected || sending || !input.value.trim()) return;
        if (!attempt || attempt.text !== input.value) attempt = {text:input.value, client_message_id:globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`};
        const sent = attempt;
        sending = true; status.textContent = 'Sending…'; controls();
        socket.timeout(8000).emit('chat_send', {room_code:ROOM_CODE, ...sent}, (error,result) => {
            if(window.cambioRoomClosed)return;
            sending = false;
            if (error || !result?.ok) {
                status.textContent = error ? 'Not confirmed. Your draft is kept; retry when connected.' : result.error;
            } else {
                receive([result.message]);
                if (input.value === sent.text) input.value = '';
                if (attempt === sent) attempt = null;
                status.textContent = 'Sent';
            }
            controls();
        });
    };
    socket.on('chat_history', data => {receive(data.messages); ready = true; status.textContent = 'Connected · Messages stay within this table'; controls();});
    socket.on('chat_message', message => receive([message]));
    socket.on('chat_error', data => {status.textContent = data.message; controls();});
    socket.on('room_joined', requestHistory);
    socket.on('house_state', requestHistory); // Covers slow script loading on the first join.
    socket.on('connect', () => {ready = false; historyRequested = false; controls();});
    socket.on('disconnect', () => {ready = false; historyRequested = false; status.textContent = 'Disconnected · Your unsent draft is kept'; controls();});
    if (currentState) requestHistory();
    controls();
})();
