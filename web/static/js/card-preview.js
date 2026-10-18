/* Local review only: one normalized artwork for stationary and travelling cards.
   Position/knowledge badges belong to the stationary slot, never to a ghost. */
(() => {
    function art(data) {
        const red=data?.suit==='Hearts'||data?.suit==='Diamonds';
        const face=!!data?.rank, color=red?'#b54b3d':'#273c35';
        const frame=`<rect x="1" y="1" width="98" height="138" rx="10" fill="${face?'#fffcf0':'#173d35'}" stroke="${face?'#dedac8':'#91a58a'}" stroke-width="1.5"/>`;
        const front=data?.rank==='Joker'?`<text x="50" y="72" font-size="28" fill="${color}">JKR</text>`:
            `<text x="50" y="48" font-size="38" fill="${color}">${escapeHtml(data?.rank||'')}</text><text x="50" y="96" font-size="42" fill="${color}">${getSuitSymbol(data?.suit)}</text>`;
        // No document-wide SVG IDs: every card, including cloned ghosts, is independent.
        const stripes=Array.from({length:22},(_,i)=>{const y=i*10-80,x1=Math.max(0,-y),x2=Math.min(82,122-y);return x2>x1?`<path d="M${9+x1} ${9+Math.max(0,y)} L${9+x2} ${9+Math.min(122,y+82)}"/>`:'';}).join('');
        const back=`<g stroke="#d4ba73" stroke-opacity=".065" stroke-width="1">${stripes}</g><rect x="9" y="9" width="82" height="122" rx="6" fill="none" stroke="#d4ba73" stroke-opacity=".32" stroke-width="1.4"/><text class="card-art-star" x="50" y="72" font-size="38" fill="#c6af74" opacity=".85">✦</text>`;
        return `<svg class="card-art" viewBox="0 0 100 140" preserveAspectRatio="none" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg"><g font-family="Georgia,serif" font-weight="700" text-anchor="middle" dominant-baseline="central">${frame}${face?front:back}</g></svg>`;
    }
    buildCardInner=(rank,suit)=>art({rank,suit});
    buildCardBack=()=>art(null);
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
