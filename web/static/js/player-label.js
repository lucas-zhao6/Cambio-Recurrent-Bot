/* Public table totals; display only. The server owns all win accounting. */
(function(root) {
    function wins(value) {
        const count = Number.isSafeInteger(value) && value >= 0 ? value : 0;
        if (document.documentElement?.lang === 'zh') return count + ' 胜';
        return `${count} ${count === 1 ? 'win' : 'wins'}`;
    }
    function label(name, count) {
        const line = document.createElement('span');
        line.className = 'player-name-line';
        const text = document.createElement('bdi');
        text.className = 'player-name-text';
        text.textContent = name;
        text.title = name;
        const total = document.createElement('span');
        total.className = 'player-wins';
        total.textContent = ' · ' + wins(count);
        line.append(text, total);
        return line;
    }
    root.CambioPlayers = {wins, label};
})(globalThis);
