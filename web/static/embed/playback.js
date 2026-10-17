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

    function describeMove(before, after) {
        if (before.phase === 'opening' && ['opening','draw'].includes(after.phase)) return {kind:'silent'};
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
                if (Number.isInteger(j)) return {kind:'swap', slots:[[a.index,Number(match[1])],[b.index,j]], caption:`${phrase('swap')} ${who(a.index)} card ${match[1]} ↔ ${who(b.index)} card ${j}`};
            }
        }
        const snapActor = names.find(p => lines.some(s => s.startsWith(`${p.name} snapped `)));
        const snaps = snapActor ? lines.filter(s => s.startsWith(`${snapActor.name} snapped `)) : [];
        if (snaps.length) {
            const slots = snaps.map(s => s.match(/ from position (\d+)\./)).filter(Boolean).map(m => [snapActor.index,Number(m[1])]);
            return {kind:'snap',slots,caption:`${snapActor.index === before.your_index ? 'You snap' : snapActor.name + ' snaps'} card${slots.length === 1 ? '' : 's'} ${slots.map(s=>s[1]).join(', ')}`};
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
            caption:`${phrase('peek')} at ${peekSlots.map(([owner,pos]) => `${who(owner)} card ${pos}`).join(' and ')}`};
        const replacement = lines.find(s => s.startsWith(`${name} replaced position `) || s.startsWith(`${name} put `));
        if (replacement) {
            const match = replacement.match(/(?:replaced position | in position )(\d+)/);
            if (match) return {kind:'replace',slots:[[actor.index,Number(match[1])]],actor:actor.index,caption:`${phrase('replace')} card ${match[1]}`};
        }
        if (lines.some(s => s.startsWith(`${name} drew `))) return {kind:'draw',actor:actor.index,caption:`${phrase('draw')} a card`};
        if (lines.some(s => s.startsWith(`${name} discarded the drawn `))) return {kind:'discard',actor:actor.index,caption:`${phrase('discard')} the draw`};
        if (!before.cambio_called && after.cambio_called) return {kind:'call',caption:`${after.cambio_caller === before.your_name ? 'You call' : after.cambio_caller + ' calls'} Cambio — final turn`};
        if (lines.some(s => s.includes('declined the checked swap'))) return {kind:'keep',caption:`${phrase('keep')} the cards`};
        if (lines.some(s => s.includes('skipped the power'))) return {kind:'skip',caption:`${phrase('skip')} the power`};
        if (['snap','snap_window'].includes(before.phase) && !snaps.length) return {kind:'silent'};
        return {kind:'pass',caption:`${phrase('end')} the move`};
    }
    const api = {Playback, describeMove, visibleLog, pause};
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.CambioPlayback = api;
})(typeof window !== 'undefined' ? window : globalThis);
