const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync('web/static/js/lobby.js', 'utf8');

function preview() {
    const places = Array.from({length:6}, () => ({dataset:{}, setAttribute(){}, removeAttribute(){}}));
    const projectors = places.map(() => ({set(portrait){this.portrait = portrait;}}));
    const ctx = {
        places, projectors, botDialog:{open:true}, compactBot:{matches:false},
        mobilePreview:{set(portrait){this.portrait = portrait;}},
        positionBot(place){ctx.slot = places.indexOf(place);}, seatPlayer(){}
    };
    vm.runInNewContext(source.slice(source.indexOf('function renderSeats('), source.indexOf("socket.on('lobby_state'")), ctx);
    ctx.show = (...portraits) => {
        const players = Object.freeze(portraits.map(portrait => Object.freeze({id:portrait, portrait})));
        ctx.slot = null;
        ctx.renderSeats({players, your_seat:portraits[0]});
        return projectors.map(p => p.portrait ?? null);
    };
    return ctx;
}

test('a new arrival moves the draft without changing the roster or claiming a seat', () => {
    const lobby = preview();
    assert.deepEqual(lobby.show(0,2), [0,1,2,null,null,null]);
    assert.equal(lobby.slot, 1);
    assert.deepEqual(lobby.show(0,2,1), [0,1,2,3,null,null]);
    assert.equal(lobby.slot, 3);
    lobby.botDialog.open = false;
    assert.deepEqual(lobby.show(0,2,1), [0,1,2,null,null,null]);
    assert.deepEqual(lobby.show(0,2,1,3), [0,1,2,3,null,null]);
});

test('after a host change, the preview follows the same rotation as the real bot', () => {
    const lobby = preview();
    const draft = lobby.show(3,2);
    assert.equal(lobby.slot, 3);
    assert.deepEqual(draft, [3,null,2,0,null,null]);
    lobby.botDialog.open = false;
    assert.deepEqual(lobby.show(3,2,0), draft);
});

test('phones show one preview in the picker and a full room shows none', () => {
    const lobby = preview();
    lobby.compactBot.matches = true;
    assert.deepEqual(lobby.show(0,1), [0,1,null,null,null,null]);
    assert.equal(lobby.mobilePreview.portrait, 2);
    assert.equal(lobby.slot, null);
    assert.deepEqual(lobby.show(0,1,2,3,4,5), [0,1,2,3,4,5]);
    assert.equal(lobby.mobilePreview.portrait, null);
});
