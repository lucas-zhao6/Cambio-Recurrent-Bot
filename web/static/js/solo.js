// A bot match is a regular table. Only open the transport on explicit play.
(() => {
    const play = document.getElementById('solo');
    if (!play) return;
    play.addEventListener('click', () => {
        const message = document.getElementById('error-msg');
        const actions = play.closest('nav');
        const label = play.lastChild.textContent;
        const client = io({forceNew:true, reconnection:false, autoConnect:false});
        let url = '';
        let finished = false, starting = false;
        message.textContent = '';
        actions.inert = true;
        play.lastChild.textContent = ' Starting…';
        const timeout = setTimeout(() => finish('The table took too long to open. Try again.'), 12000);
        function finish(error) {
            if (finished) return;
            finished = true;
            clearTimeout(timeout);
            client.disconnect();
            play.lastChild.textContent = label;
            actions.inert = false;
            // Restore the menu even if the browser caches this page for Back.
            if (url) return location.assign(url);
            message.textContent = error;
            play.focus();
        }
        let name = 'You';
        try { name = localStorage.getItem('cambio-name')?.trim() || name; } catch {}
        client.on('connect', () => client.emit('create_room', {name}));
        client.on('room_joined', room => {
            url = room.url;
            client.emit('add_player', {room_code:room.code, name:name.toLowerCase() === 'robin' ? 'Pip' : 'Robin', type:play.dataset.bot});
        });
        client.on('lobby_state', room => {
            if (starting || room.players.length !== 2 || room.active) return;
            starting = true;
            client.emit('start_game', {room_code:room.code});
        });
        client.on('game_started', () => finish());
        client.on('error', e => finish(e.message));
        client.on('connect_error', () => finish('Unable to connect. Try again.'));
        client.on('disconnect', () => finish('Connection lost. Try again.'));
        client.connect();
    });
})();
