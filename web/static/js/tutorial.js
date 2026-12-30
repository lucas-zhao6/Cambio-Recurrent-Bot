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
    const chinese = [
        {
            title: '点数越少越好',
            prompts: ['每人起手四张牌。本局结束后，手牌总点数最低的人获胜。'],
            rows: [['红 K', '−1'], ['Joker', '0'], ['A', '1'], ['2 – 10', '牌面点数'], ['J、Q、黑 K', '10']],
            tip: '正式游戏中，点「准备好了」前先记住下面两张牌。练习时这两张牌会一直亮着。'
        },
        {
            title: '摸牌与换牌',
            prompts: ['点发光的牌堆摸牌。正式游戏中会自动摸牌。', '你摸到了 3。点手里的 9，用 3 换掉它。', '总点数少了 6 分。换下的 9 进了弃牌堆。'],
            tip: '可以换掉任意一张手牌，包括暗牌。也可以直接弃掉刚摸的牌。'
        },
        {
            title: '发动技能',
            prompts: ['你摸到了 7。弃掉它就能查看一张自己的牌。', '点手里发光的那张暗牌，看看是什么。', '是 2！只有你看到了这张牌，记住它的位置。'],
            rows: [['7、8', '看自己的一张牌'], ['9、10', '看对手的一张牌'], ['J、Q', '盲换任意两张牌'], ['黑 K', '先看双方各一张牌，再决定换不换']],
            tip: '只有弃掉刚摸的牌才能发动技能。也可以跳过。'
        },
        {
            title: '甩掉相同的牌',
            prompts: ['弃牌堆最上面是 3。点你手里的 3，选中它。', '点「甩掉选中的牌」，把 3 放进弃牌堆。', '少了一张牌，总点数也少了 3 分。任何人弃牌后都可以甩牌，也可以跳过。'],
            tip: '甩牌只看点数，不看花色。甩错的牌会亮给所有人看，再退回手里，还要罚摸一张暗牌。'
        },
        {
            title: '喊 Cambio',
            prompts: ['觉得自己的总点数最低？在回合结束时喊 Cambio。每位对手再走一回合，然后一起亮牌。'],
            tip: '没把握就选「继续」。对手也可以喊 Cambio。最低分相同则平局。'
        }
    ];
    return function showLesson(step, practice, lang = 'en') {
        const lesson = (lang === 'zh' ? chinese : lessons)[step];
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
        byId('deck').firstChild.setAttribute('aria-label', lang === 'zh' ? '从牌堆摸牌' : 'Draw from deck');
        if (!byId('solo')) return;
        byId('solo').hidden = step !== lessons.length - 1;
        const next = document.querySelector('.primary, #solo:not([hidden])') || document.querySelector('.playable');
        if (next && (step || practice || byId('widget').dataset.started)) next.focus({preventScroll:true});
        byId('widget').dataset.started = 'true';
    };
})();
