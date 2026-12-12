/* Local review only: one normalized artwork for stationary and travelling cards.
   Position/knowledge badges belong to the stationary slot, never to a ghost. */
(() => {
    function art(data) {
        return data?.rank ? buildCardInner(data.rank, data.suit) : buildCardBack();
    }
    const originalRender=renderState;
    renderState=state=>{
        originalRender(state);
        document.querySelectorAll('.play-table .card-back').forEach(card=>{if(!card.querySelector('.card-art'))card.insertAdjacentHTML('afterbegin',art(null));});
    };
    // Deck count is pile metadata, not part of the back of a card in flight.
    const count=document.getElementById('deck-count');
    document.querySelector('.deck-card').parentElement.querySelector('.pile-label').append(' · ',count);
    const originalHeldRect=heldRect;
    heldRect=(state,owner)=>owner===state.your_index&&window.CambioCardPreview?.landingRect?window.CambioCardPreview.landingRect:originalHeldRect(state,owner);
    motionCard=(data,rect)=>{
        const card=document.createElement('div');card.className='card motion-card '+(data?.rank?`card-face ${getSuitClass(data.suit)}`:'card-back');
        card.setAttribute('aria-hidden','true');card.innerHTML=art(data);
        Object.assign(card.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`});
        document.body.append(card);return card;
    };
    flyCard=async(data,from,to,signal,bend=0)=>{
        if(!from||!to||signal.aborted)return;
        const ghost=motionCard(data,from),reduced=matchMedia('(prefers-reduced-motion:reduce)').matches;
        const box=r=>({left:`${r.left}px`,top:`${r.top}px`,width:`${r.width}px`,height:`${r.height}px`});
        // Animate actual box dimensions. Scaling a source-size card also scales its
        // border, fonts and insets, which used to disagree with the destination.
        const middle={left:(from.left+to.left)/2+bend,top:(from.top+to.top)/2-22,width:(from.width+to.width)/2,height:(from.height+to.height)/2};
        const frames=reduced?[{...box(to),opacity:0},{...box(to),opacity:1},{...box(to),opacity:0}]:
            [{...box(from),transform:'rotate(0deg)'},{...box(middle),transform:`rotate(${bend?8:-5}deg)`,offset:.5},{...box(to),transform:'rotate(0deg)'}];
        try{await runMotion(ghost,frames,1200,signal);}finally{ghost.remove();}
    };
    window.CambioCardPreview={art};
})();
