const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync('web/static/js/lobby.js', 'utf8');

function entry() {
    const tile = () => ({textContent:'', classList:{toggle(key, state){this[key] = state;}}});
    const cards = Array.from({length:6}, tile);
    const input = {
        previousElementSibling:{children:cards},
        clientWidth:240, value:'', selectionStart:0, selectionEnd:0,
        setSelectionRange(a, b){this.selectionStart = a; this.selectionEnd = b;},
        setRangeText(text, a, b) {
            this.value = this.value.slice(0, a) + text + this.value.slice(b);
            this.setSelectionRange(a + text.length, a + text.length);
        },
        dispatchEvent(event){this['on' + event.type]();}
    };
    const error = tile();
    const document = {activeElement:input, addEventListener(type, fn){this[type] = fn;}};
    const $ = id => id === 'room-code' ? input : error;
    vm.runInNewContext(source.slice(source.indexOf('function setupCodeHand('), source.indexOf('function updateControls(')), {document, $, Event});
    return {
        input, cards, error,
        select(start, end = start){input.setSelectionRange(start, end); document.selectionchange();},
        blur(){document.activeElement = null; input.onblur();},
        paste(text){input.onpaste({clipboardData:{getData:()=>text}, preventDefault(){}});},
        letters(){return cards.map(card => card.textContent).join('');}
    };
}

test('the caret stays on a single card at both ends and disappears during selection or blur', () => {
    const {cards, paste, select, blur} = entry();
    const current = () => cards.flatMap((card, i) => card.classList.current ? [i] : []);
    assert.deepEqual(current(), [0]);
    paste('ABC234');
    assert.deepEqual(current(), [5]);
    assert.equal(cards[5].classList['at-end'], true);
    for (let i = 5; i >= 0; i--) {
        select(i);
        assert.deepEqual(current(), [i]);
        assert.equal(cards[5].classList['at-end'], false);
    }
    select(0, 6);
    assert.deepEqual(current(), []);
    assert.ok(cards.every(card => card.classList.selected));
    select(3);
    blur();
    assert.deepEqual(current(), []);
});

test('typing and correcting a room code keeps the cards aligned with one input', () => {
    const {input, cards, letters} = entry();
    input.value = 'ab-2';
    input.setSelectionRange(4, 4);
    input.oninput();
    assert.equal(letters(), 'AB2');
    assert.equal(input.selectionStart, 3);
    assert.equal(cards[3].classList.current, true);
    input.setRangeText('f9K', 3, 3);
    input.oninput();
    input.onclick({detail:1, offsetX:60});
    assert.deepEqual([input.selectionStart, input.selectionEnd], [1, 2]);
    assert.equal(cards[1].classList.selected, true);
    input.setRangeText('r', input.selectionStart, input.selectionEnd);
    input.oninput();
    assert.equal(letters(), 'AR2F9K');
});

test('pasting an invitation replaces the code and malformed links leave it intact', () => {
    const {input, paste, letters, error} = entry();
    paste('abc 234');
    assert.equal(letters(), 'ABC234');
    paste('https://example.org/room/zYx789?invite=1');
    assert.equal(input.value, 'ZYX789');
    assert.equal(letters(), input.value);
    paste('https://example.org/room/123');
    assert.equal(input.value, 'ZYX789');
    assert.match(error.textContent, /six-character code/);
});
