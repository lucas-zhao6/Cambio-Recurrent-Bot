/* Ordered playback of viewer-filtered snapshots. No hidden simulator data. */
(function (root) {
    // Also filter history from servers/rounds started before pass logging was
    // removed. Never display or animate these legacy private opportunities.
    function visibleLog(log = []) {
        return log.filter(line => !line.endsWith(' passed the snap opportunity.'));
    }

    function pause(ms, signal) {
        return new Promise(resolve => {
            if (signal.aborted) return resolve();
            const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
            const timer = setTimeout(done, ms);
            signal.addEventListener('abort', done, {once:true});
        });
    }

    class Playback {
        constructor({present, animate, busy, hold = 600, peekHold = 3500, onError = console.error}) {
            Object.assign(this, {present, animate, onBusy:busy, hold, peekHold, onError});
            this.state = null;
            this.queue = [];
            this.busy = false;
            this.controller = new AbortController();
            this.latestRevision = -1;
        }
        reset() {
            this.controller.abort();
            this.controller = new AbortController();
            this.queue = [];
            this.state = null;
            this.latestRevision = -1;
            this.busy = false;
            this.onBusy(false);
        }
        receive(state) {
            state = {...state, log:visibleLog(state.log)};
            if (!this.state || state.round_id !== this.state.round_id) {
                this.reset();
                this.state = state;
                this.latestRevision = state.revision;
                if (state.peek?.length) this.drain(true);
                else this.present(state, true); // Reconnect snapshots have no old peeks.
                return;
            }
            if (state.revision <= this.latestRevision) return;
            this.latestRevision = state.revision;
            this.queue.push(state);
            if (!this.busy) this.drain();
        }
        async drain(initialPeek = false) {
            const signal = this.controller.signal;
            this.busy = true;
            this.onBusy(true);
            if (initialPeek) {
                this.present(this.state, false);
                await pause(this.peekHold, signal);
                if (signal.aborted) return;
                this.state = {...this.state, peek:null};
                this.present(this.state, false);
            }
            while (this.queue.length && !signal.aborted) {
                const next = this.queue.shift();
                if (!next.peek?.length && describeMove(this.state, next).kind === 'silent') {
                    this.state = next;
                    continue;
                }
                try { await this.animate(this.state, next, signal); }
                catch (error) { if (!signal.aborted) this.onError(error); }
                if (signal.aborted) return;
                this.state = next;
                this.present(next, false);
                await pause(next.peek?.length ? this.peekHold : this.hold, signal);
                if (signal.aborted) return;
                this.state = {...next, peek:null};
                if (next.peek?.length) this.present(this.state, false);
            }
            if (signal.aborted) return;
            this.busy = false;
            this.onBusy(false);
            this.present(this.state, true);
        }
    }

    async function playSnapAttempts(attempts, handlers, signal) {
        for (const attempt of attempts) {
            if (signal.aborted) return;
            await handlers.attempt(attempt);
        }
        // Match the atomic engine: finish attempts before drawing penalties,
        // because newly successful discards may be needed for recycling.
        if (signal.aborted) return;
        await handlers.rearrange?.();
        if (signal.aborted) return;
        if (attempts.some(a => a.penalty_position != null)) await handlers.preparePenalties?.();
        for (const attempt of attempts) {
            if (signal.aborted) return;
            if (attempt.penalty_position != null) await handlers.penalty(attempt);
        }
    }

    // The destination is a real, hidden card in the final hand layout. Measure
    // both endpoints each frame so a scroll/resize cannot leave a stale landing.
    async function landPenalty({source, target, createGhost, reduced = false, duration = 450}, signal) {
        if (signal.aborted) return;
        const ghost = createGhost(source.getBoundingClientRect());
        ghost.dataset.penaltyTarget = target.dataset.position;
        try {
            await new Promise(resolve => {
                let frame, start;
                const finish = () => { cancelAnimationFrame(frame); signal.removeEventListener('abort', finish); resolve(); };
                const step = now => {
                    if (signal.aborted) return finish();
                    start ??= now;
                    const t = Math.min(1, (now - start) / duration), progress = 1 - Math.pow(1 - t, 3);
                    const from = source.getBoundingClientRect(), to = target.getBoundingClientRect();
                    for (const key of ['left','top','width','height']) {
                        const value = reduced ? to[key] : from[key] + (to[key] - from[key]) * progress;
                        ghost.style[key] = `${value}px`;
                    }
                    ghost.style.opacity = reduced ? String(t) : '1';
                    if (t === 1) {
                        // Swap ghost for stationary card in the same frame.
                        target.classList.remove('motion-source');
                        return finish();
                    }
                    frame = requestAnimationFrame(step);
                };
                signal.addEventListener('abort', finish, {once:true});
                frame = requestAnimationFrame(step);
            });
        } finally { ghost.remove(); }
    }

    // Native smooth scrolling moves the whole overflow hand continuously. Wait
    // until the target stops moving before measuring the next card flight.
    async function revealSlot(target, signal, {reduced = false} = {}) {
        if (!target || signal.aborted) return;
        target.scrollIntoView({block:'nearest', inline:'nearest', behavior:reduced?'instant':'smooth'});
        if (reduced) return;
        await new Promise(resolve => {
            let frame, start, stableSince, previous;
            const finish = () => { cancelAnimationFrame(frame); signal.removeEventListener('abort',finish); resolve(); };
            const step = now => {
                if (signal.aborted) return finish();
                start ??= now;
                const rect=target.getBoundingClientRect();
                if (!previous || Math.abs(rect.left-previous.left)>.1 || Math.abs(rect.top-previous.top)>.1) stableSince=now;
                previous=rect;
                if (now-stableSince>=120 || now-start>=1500) return finish();
                frame=requestAnimationFrame(step);
            };
            signal.addEventListener('abort',finish,{once:true});
            frame=requestAnimationFrame(step);
        });
    }

    // Public slot continuity only. No engine token or hidden card identity is
    // needed: successful removals compact survivors in their original order.
    function survivorSlots(length, removed) {
        const gone = new Set(removed);
        return Array.from({length}, (_, from) => from).filter(from => !gone.has(from))
            .map((from, to) => ({from, to}));
    }

    function interpolateBox(from, to, t) {
        return Object.fromEntries(['left','top','width','height'].map(key => [key, from[key] + (to[key] - from[key]) * t]));
    }

    // Clone the already visible artwork, then follow its mapped destination.
    // All cards share one clock, including other hands displaced by grid growth.
    // Remeasure destinations and clipping on every frame (scroll/resize safe).
    async function slideSlots(entries, signal, {duration = 1200, reduced = false, skipStationary = false} = {}) {
        const paint = progress => {
            // Read the complete layout before writing any ghost styles. This
            // avoids forcing one layout per card in large, scrolling hands.
            const clips=new Map();
            const measured=entries.map(entry=>{
                const key=entry.clipGroup||entry;
                if (entry.clipTarget && !clips.has(key)) clips.set(key,entry.clipTarget());
                return {entry,to:entry.target.getBoundingClientRect(),clipTo:clips.get(key)};
            });
            for (const {entry,to,clipTo} of measured) {
                const box = interpolateBox(entry.from, to, progress);
                for (const key of ['left','top','width','height']) entry.ghost.style[key] = `${box[key]}px`;
                if (entry.clipFrom && clipTo) {
                    const clip = interpolateBox(entry.clipFrom, clipTo, progress);
                    const top = Math.max(0,clip.top-box.top), left = Math.max(0,clip.left-box.left);
                    const bottom = Math.max(0,box.top+box.height-clip.top-clip.height);
                    const right = Math.max(0,box.left+box.width-clip.left-clip.width);
                    entry.ghost.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
                }
            }
        };
        try {
            if (signal.aborted) return;
            paint(0); // No frame may paint the new layout before its old positions.
            if (skipStationary && entries.every(entry=>{
                const to=entry.target.getBoundingClientRect();
                return ['left','top','width','height'].every(key=>Math.abs(entry.from[key]-to[key])<.1);
            })) return;
            if (!reduced && entries.length) await new Promise(resolve => {
                let frame, start;
                const finish = () => { cancelAnimationFrame(frame); signal.removeEventListener('abort',finish); resolve(); };
                const step = now => {
                    if (signal.aborted) return finish();
                    start ??= now;
                    const t = Math.min(1,(now-start)/duration);
                    paint(1-Math.pow(1-t,3));
                    if (t === 1) return finish();
                    frame = requestAnimationFrame(step);
                };
                signal.addEventListener('abort',finish,{once:true});
                frame=requestAnimationFrame(step);
            });
        } finally {
            for (const {target,ghost} of entries) {
                // Labels change to final positions exactly when the card lands.
                target.classList.remove('motion-source','hand-slide-target');
                ghost.remove();
            }
        }
    }

    function describeMove(before, after) {
        if (before.phase === 'opening' && ['opening','draw'].includes(after.phase)) return {kind:'silent'};
        const event = after.snap_event;
        if (event?.attempts?.length && event.id !== before.snap_event?.id) {
            return {kind:'snap_attempts', actor:event.player, attempts:event.attempts,
                targetRank:event.target_rank, caption:'Snap attempts'};
        }
        const names = [{index:before.your_index, name:before.your_name}, ...before.opponents];
        const lines = visibleLog(after.log).slice(visibleLog(before.log).length).map(s => s.replace(/^Turn \d+ · /, ''));
        const actor = names.find(p => p.name === before.current_player);
        const name = actor ? actor.name : before.current_player;
        const phrase = verb => `${actor?.index === before.your_index ? 'You' : name} ${verb}${actor?.index === before.your_index ? '' : 's'}`;
        const who = p => p === before.your_index ? 'your' : `${names.find(n => n.index === p)?.name || 'Opponent'}’s`;
        // All matching uses public action positions and already-filtered logs.
        // Never extract card faces from captions or fetch hidden game state.
        const swaps = lines.find(s => s.startsWith('Swapped '));
        if (swaps) {
            for (const a of names) for (const b of names) {
                const prefix = `Swapped ${a.name} (position `;
                if (!swaps.startsWith(prefix)) continue;
                const suffix = swaps.slice(prefix.length);
                const match = suffix.match(/^(\d+)\) ↔ /);
                if (!match) continue;
                const target = suffix.slice(match[0].length);
                const escaped = `${b.name} (position `;
                if (!target.startsWith(escaped)) continue;
                const j = Number.parseInt(target.slice(escaped.length), 10);
                if (Number.isInteger(j)) return {kind:'swap', slots:[[a.index,Number(match[1])],[b.index,j]], caption:`${phrase('swap')} ${who(a.index)} card ↔ ${who(b.index)} card`};
            }
        }
        const snapActor = names.find(p => lines.some(s => s.startsWith(`${p.name} snapped `)));
        const snaps = snapActor ? lines.filter(s => s.startsWith(`${snapActor.name} snapped `)) : [];
        const penaltyActor=names.find(p=>lines.some(s=>s.startsWith(`${p.name} missed a snap at position `)));
        const penalties=penaltyActor?lines.filter(s=>s.startsWith(`${penaltyActor.name} received a face-down penalty card at position `)).map(s=>Number(s.match(/position (\d+)\./)[1])):[];
        if (snaps.length || penaltyActor) {
            const slots = snaps.map(s => s.match(/ from position (\d+)\./)).filter(Boolean).map(m => [snapActor.index,Number(m[1])]);
            const player=snapActor||penaltyActor;
            const caption=snaps.length?`${player.index === before.your_index ? 'You snap' : player.name + ' snaps'} ${slots.length} card${slots.length === 1 ? '' : 's'}`:`${player.index === before.your_index?'You miss':player.name+' misses'} the snap`;
            return {kind:snaps.length?'snap':'penalty',slots,actor:player.index,penalties,
                caption:caption+(penalties.length?` · +${penalties.length} face-down penalty card${penalties.length===1?'':'s'}`:'')};
        }
        const peeks = lines.filter(s => s.startsWith(`${name} peeked at `));
        const peekSlots = [];
        for (const peek of peeks) for (const target of names) {
            const prefix = `${name} peeked at ${target.name} (position `;
            if (peek.startsWith(prefix)) {
                const pos = Number.parseInt(peek.slice(prefix.length), 10);
                peekSlots.push([target.index,pos]);
            }
        }
        if (peekSlots.length) return {kind:'peek',slots:peekSlots,actor:actor.index,
            caption:`${phrase('peek')} at ${peekSlots.map(([owner,pos]) => `${who(owner)} card`).join(' and ')}`};
        const replacement = lines.find(s => s.startsWith(`${name} replaced position `) || s.startsWith(`${name} put `));
        if (replacement) {
            const match = replacement.match(/(?:replaced position | in position )(\d+)/);
            if (match) return {kind:'replace',slots:[[actor.index,Number(match[1])]],actor:actor.index,caption:`${phrase('replace')} a card`};
        }
        if (lines.some(s => s.startsWith(`${name} drew `))) return {kind:'draw',actor:actor.index,caption:`${phrase('draw')} a card`};
        if (lines.some(s => s.startsWith(`${name} discarded the drawn `))) return {kind:'discard',actor:actor.index,caption:`${phrase('discard')} the draw`};
        if (!before.cambio_called && after.cambio_called) return {kind:'call',caption:`${after.cambio_caller === before.your_name ? 'You call' : after.cambio_caller + ' calls'} Cambio — final turn`};
        if (lines.some(s => s.includes('declined the checked swap'))) return {kind:'keep',caption:`${phrase('keep')} the cards`};
        if (lines.some(s => s.includes('skipped the power'))) return {kind:'skip',caption:`${phrase('skip')} the power`};
        if (['snap','snap_window'].includes(before.phase) && !snaps.length) return {kind:'silent'};
        return {kind:'pass',caption:`${phrase('end')} the move`};
    }
    const api = {Playback, describeMove, visibleLog, pause, playSnapAttempts, landPenalty, survivorSlots, slideSlots, revealSlot};
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.CambioPlayback = api;
})(typeof window !== 'undefined' ? window : globalThis);
