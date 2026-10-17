"""Audit engine token continuity against public positions after every snap shape."""
import pytest
from custom_game.engine import Action
from tests.visibility_support import manager,arranged
from tests.test_snap_penalties import snapping


@pytest.mark.parametrize('size',[4,5,6,7,12,30])
@pytest.mark.parametrize('selected',[(0,),(2,),(0,2),(1,3),(0,1,2,3)])
def test_survivor_numbers_and_return_slots_match_actual_card_tokens(size,selected):
    m=manager(visibility=True)
    g=snapping(arranged(own=('3C','4C','3D','6C'),draw='3S'));m.game=g
    for _ in range(size-4):g.hands[0].append(g.deck.pop())
    original=g.hands[0].copy();g.known[0].update(original)
    m._step(Action('snap',selected))
    removed=[i for i in selected if g.values[original[i]].rank=='3']
    survivors=[t for i,t in enumerate(original) if i not in removed]
    assert g.hands[0][:len(survivors)]==survivors
    state=m.view('you')
    survivor_positions=[i for i in range(size) if i not in removed]
    assert [c['position'] for c in state['own_hand'][:len(survivors)]]==survivor_positions
    assert state['hand_capacity']>=max(4,size)
    for pos,token in enumerate(survivors):
        assert state['own_hand'][pos]['card']==str(g.values[token])
    for attempt in g.last_snap['attempts']:
        if not attempt['correct']:
            returned=attempt['return_position']
            assert g.hands[0][returned]==original[attempt['position']]
    penalties=g.last_snap['penalty_positions']
    assert penalties==list(range(len(survivors),len(g.hands[0])))
    assert all(not state['own_hand'][pos]['known'] for pos in penalties)
    assert all('token' not in card and 'id' not in card for card in state['own_hand'])


def test_stale_snap_selection_cannot_hit_a_different_card_after_compaction():
    m=manager();m.game=snapping(arranged(own=('3C','4C','3D','6C'),draw='3S'))
    old=m.view('you')
    assert m.submit_decision('you',dict(kind='snap',args=[0],round_id=m.round_id,revision=old['revision']))
    after=m.game.hands[0].copy();revision=m.game.revision
    # Even though position 0 still exists, the old choice cannot act on its new card.
    assert m.submit_decision('you',dict(kind='snap',args=[0],round_id=m.round_id,revision=old['revision'])) is None
    assert m.game.hands[0]==after and m.game.revision==revision
    assert m.socketio.messages[-2][0]=='error'
