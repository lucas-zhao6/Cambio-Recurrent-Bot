/* Room closure ends this subscription, never the browser's identity cookie. */
(() => {
    let closed = false;
    const messages = {host_ended:'The host ended this table.', inactive:'This table closed after 30 minutes without activity.'};
    const entry = document.getElementById('error-msg');
    const reason = new URLSearchParams(location.search).get('closed');
    if(entry && messages[reason]){entry.textContent=messages[reason];history.replaceState({},'',location.pathname);}
    function controls(isHost){
        const leave=document.getElementById('leave-btn');
        if(leave){leave.textContent=isHost?'End table':'Leave table';leave.classList.toggle('btn-end-table',isHost);}
        document.querySelectorAll('[data-end-table]').forEach(button=>{button.hidden=!isHost;});
    }
    socket.on('room_joined',data=>controls(data.is_host));
    socket.on('lobby_state',data=>controls(data.is_host));
    socket.on('recovery_state',data=>{if(typeof PLAYER_ID!=='undefined')controls(data.host_seat===PLAYER_ID);});
    const confirmEnd = document.getElementById('end-game');
    if (confirmEnd) {
        document.querySelectorAll('[data-end-table]').forEach(button=>{
            button.onclick=()=>{
                confirmEnd.returnValue = '';
                confirmEnd.showModal();
            };
        });
        confirmEnd.addEventListener('close', () => {
            if(!closed && confirmEnd.returnValue==='end') socket.emit('end_table',{room_code:ROOM_CODE});
        });
    }
    socket.on('room_closed',data=>{
        const code=typeof ROOM_CODE!=='undefined'?ROOM_CODE:room?.code;
        if(closed || data.code!==code)return;
        closed=true;
        window.cambioRoomClosed=true;
        if(typeof recoveryRefresh!=='undefined')clearTimeout(recoveryRefresh);
        if(typeof lobbyRecoveryRefresh!=='undefined')clearTimeout(lobbyRecoveryRefresh);
        if(typeof recoveryTicker!=='undefined')clearInterval(recoveryTicker);
        socket.io.reconnection(false);
        socket.removeAllListeners();
        socket.disconnect();
        if(typeof playback!=='undefined')playback?.reset();
        document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
        location.replace('/?closed='+(messages[data.reason]?data.reason:'inactive'));
    });
    controls(typeof room!=='undefined'?!!room?.is_host:typeof roomHost!=='undefined'&&roomHost);
})();
