/* One face layout for the table, moving cards, and homepage miniatures. */
window.CambioCardFace = {
  create(rank, suit) {
    const face=document.createElement('span');face.className='cambio-card-face';
    const label=document.createElement('span');label.className='cambio-card-rank';label.textContent=rank==='Joker'?'JKR':rank;
    if(rank==='Joker')face.classList.add('cambio-card-joker');
    const symbol=document.createElement('span');symbol.className='cambio-card-suit';symbol.setAttribute('aria-hidden','true');
    const paths={
      Hearts:'M12 21C10 19 2 13 2 7.5C2 2 9 1 12 6C15 1 22 2 22 7.5C22 13 14 19 12 21Z',
      Diamonds:'M12 1L21 12L12 23L3 12Z',
      Spades:'M12 1C9 5 2 9 2 14C2 19 8 21 11 16C11 19 9 21 8 22H16C15 21 13 19 13 16C16 21 22 19 22 14C22 9 15 5 12 1Z',
      Clubs:'M12 1A5 5 0 0 0 8 9A5.5 5.5 0 1 0 10.5 17C10.5 19 9 21 8 22H16C15 21 13.5 19 13.5 17A5.5 5.5 0 1 0 16 9A5 5 0 0 0 12 1Z'
    };
    if(paths[suit]){
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('focusable','false');
      const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',paths[suit]);svg.append(path);symbol.append(svg);
    }
    face.append(label,symbol);return face;
  }
};
