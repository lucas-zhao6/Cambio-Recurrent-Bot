// Only a visible card has a rank and suit. Every concealed card uses the same back.
window.CambioDeck = {
  url(rank, suit) {
    let name = 'back';
    if (rank === 'Joker') name = 'joker';
    else if (/^(?:[2-9]|10|A|J|Q|K)$/.test(rank) && ['Hearts', 'Diamonds', 'Clubs', 'Spades'].includes(suit)) {
      name = suit.toLowerCase() + '-' + rank.toLowerCase();
    }
    return this.faces?.[name] ?? '/static/arcade/deck/' + name + '.webp';
  }
};
