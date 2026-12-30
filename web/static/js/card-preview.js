/* Keep card travel aligned with the live hand and the draw prompt. */
(() => {
    // Deck count is pile metadata, not part of the back of a card in flight.
    const count=document.getElementById('deck-count');
    document.querySelector('.deck-card').parentElement.querySelector('.pile-label').append(' · ',count);
    const originalHeldRect=heldRect;
    heldRect=(state,owner)=>owner===state.your_index&&window.CambioCardPreview?.landingRect?window.CambioCardPreview.landingRect:originalHeldRect(state,owner);
    window.CambioCardPreview={landingRect:null};
})();
