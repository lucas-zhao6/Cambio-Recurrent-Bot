// Live tables and both practice views use the same card art, paths and timing.
// Callers measure their own layout and own the state change after the animation.
function motionCard(data, rect) {
    const card = document.createElement('div');
    card.className = 'card motion-card ' + (data?.rank ? 'card-face' : 'card-back');
    card.setAttribute('aria-hidden', 'true');
    if (data?.rank) {
        const face = document.createElement('img');
        face.className = 'card-art';
        face.src = window.CambioDeck.url(data.rank, data.suit);
        face.alt = '';
        face.draggable = false;
        card.append(face);
    }
    Object.assign(card.style, cardBox(rect));
    document.body.appendChild(card);
    return card;
}

function cardBox(rect) {
    return {left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`};
}

function heldRectForHand(hand) {
    const r = hand.getBoundingClientRect();
    const width = 50, center = r.left + r.width / 2;
    // Leave room for the outward arc when the last opponent replaces a card.
    // A hand scrolled offscreen should still draw from its own position.
    const left = r.right <= innerWidth ? Math.min(center + 36, innerWidth - width - 32) : center + 36;
    return {left, top:r.top + 12, width, height:68};
}

async function runMotion(element, frames, duration, signal) {
    if (signal.aborted) return;
    const animation = element.animate(frames, {duration,easing:'cubic-bezier(.3,.05,.2,1)',fill:'forwards'});
    const cancel = () => animation.cancel();
    signal.addEventListener('abort',cancel,{once:true});
    try { await animation.finished; } catch (_) { /* Restart/reconnect cancels old visuals. */ }
    finally { signal.removeEventListener('abort',cancel); }
}

async function flyCard(data, from, to, signal, bend = 0) {
    if (!from || !to || signal.aborted) return;
    const ghost = motionCard(data, from);
    // Animate box dimensions so the border and artwork still fit at landing.
    const middle = {
        left: (from.left + to.left) / 2 + bend, top: (from.top + to.top) / 2 - 22,
        width: (from.width + to.width) / 2, height: (from.height + to.height) / 2
    };
    const frames = matchMedia('(prefers-reduced-motion: reduce)').matches
        ? [0, 1, 0].map(opacity => ({...cardBox(to), opacity}))
        : [
            {...cardBox(from), transform: 'rotate(0deg)'},
            {...cardBox(middle), transform: `rotate(${bend ? 8 : -5}deg)`, offset: .5},
            {...cardBox(to), transform: 'rotate(0deg)'}
        ];
    try { await runMotion(ghost, frames, 1200, signal); }
    finally { ghost.remove(); }
}

function flyReplacement(held, outgoing, from, slot, discard, signal) {
    return Promise.all([
        flyCard(outgoing, slot, discard, signal, -24),
        flyCard(held, from, slot, signal, 24)
    ]);
}

function holdSnapMatch(signal) {
    return CambioPlayback.pause(450, signal);
}

async function peekCard(el, signal) {
    if (!el || signal.aborted) return;
    el.classList.add('motion-target');
    const eye = document.createElement('span');
    eye.className = 'motion-eye';
    eye.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
    el.appendChild(eye);
    try {
        await runMotion(eye, [
            {opacity: 0, transform: 'scale(.7)'},
            {opacity: 1, transform: 'scale(1)', offset: .3},
            {opacity: 1}
        ], 1200, signal);
    } finally {
        eye.remove();
        el.classList.remove('motion-target');
    }
}

async function showCambioCall(table, signal) {
    table.classList.add('motion-cambio');
    try { await CambioPlayback.pause(1500, signal); }
    finally { table.classList.remove('motion-cambio'); }
}
