window.CambioCardFace = {
  create(rank, suit) {
    const face = document.createElement('img');
    face.src = window.CambioDeck.url(rank, suit);
    face.className = 'arcade-face';
    face.alt = '';
    face.draggable = false;
    return face;
  }
};
