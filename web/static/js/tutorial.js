// Short instructions leave the practice hand in view on narrow screens.
// Card state, targets and progression are shared with the homepage widget.
window.CambioTutorial = (() => {
    const lessons = [
        {
            title: 'Lowest hand wins',
            prompts: ['Start with four cards. At the end of the round, the lowest total wins.'],
            rows: [['Red K', '−1'], ['Joker', '0'], ['Ace', '1'], ['2 – 10', 'Face value'], ['J, Q, black K', '10']],
            tip: 'Memorize your bottom two before pressing Ready. They stay face up here for practice.'
        },
        {
            title: 'Draw and replace',
            prompts: ['Pick the glowing deck to draw. In a live game, you draw automatically.', 'You drew a 3. Pick your 9 to replace it with the 3.', 'That saved you 6 points. Your old 9 goes on the discard pile.'],
            tip: 'You can replace any of your cards, even a hidden one. You can also discard your draw.'
        },
        {
            title: 'Use a power',
            prompts: ['Your next draw is a 7. Discard it to unlock a peek.', 'Pick the glowing card in your hand to peek at it.', 'It’s a 2. Only you saw that card. Remember where it is.'],
            rows: [['7, 8', 'Peek at one of yours'], ['9, 10', 'Peek at an opponent’s card'], ['J, Q', 'Swap two cards blind'], ['Black K', 'Peek at one from each hand, then decide whether to swap']],
            tip: 'Powers are optional. Only discarding the card you just drew offers a power.'
        },
        {
            title: 'Snap a match',
            prompts: ['The top discard is a 3. Pick your matching 3 to get rid of it.', 'Choose “Snap selected” to send your 3 to the discard pile.', 'You shed a card and saved 3 more points. You can snap after anyone discards, or choose Skip.'],
            tip: 'Only the rank has to match. A wrong guess reveals your card, puts it back and adds a hidden penalty card.'
        },
        {
            title: 'Call Cambio',
            prompts: ['Think you have the lowest total? Call Cambio at the end of your turn. Each opponent gets one last turn, then everyone reveals their cards.'],
            tip: 'If you’re unsure, choose Continue. Your opponents can call too. A tie for lowest is a draw.'
        }
    ];
    return function showLesson(step, practice) {
        const lesson = lessons[step];
        const byId = id => document.getElementById(id);
        byId('title').textContent = lesson.title;
        byId('instruction').textContent = lesson.prompts[practice];
        const extra = byId('guide-extra');
        extra.replaceChildren();
        if (lesson.rows) {
            const ranks = document.createElement('dl');
            if (step === 0) ranks.className = 'values';
            for (const [rank, value] of lesson.rows) {
                const dt = document.createElement('dt'), dd = document.createElement('dd');
                dt.textContent = rank;
                dd.textContent = value;
                ranks.append(dt, dd);
            }
            extra.append(ranks);
        }
        const tip = document.createElement('p');
        tip.textContent = lesson.tip;
        extra.append(tip);
        document.querySelectorAll('.progress i').forEach((mark, i) => mark.classList.toggle('lit', i <= step));
        byId('solo').hidden = step !== lessons.length - 1;
        byId('deck').firstChild.setAttribute('aria-label', 'Draw from deck');
        const next = document.querySelector('.primary, #solo:not([hidden])') || document.querySelector('.playable');
        if (next && (step || practice || byId('widget').dataset.started)) next.focus({preventScroll:true});
        byId('widget').dataset.started = 'true';
    };
})();
