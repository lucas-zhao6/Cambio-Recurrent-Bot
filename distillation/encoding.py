"""Shared v1.5 observation and candidate encodings."""
import numpy as np
from custom_game.engine import RULES_VERSION
from custom_game.policies import DecisionModel

VERSION = 'decision-gru-15-posterior-v2'
PHASES = ('action','peek_own','peek_other','blind_swap','king_target','king_decide','snap','call')
KINDS = ('discard','replace','skip_power','peek','swap','king_peek','keep','confirm_swap','snap','continue','call')
RANKS = ('A','2','3','4','5','6','7','8','9','10','J','Q','K','Joker')
CARD = 40
STATE = 8+7+7+11+6*(CARD+4)+4*CARD
ACTION = len(KINDS)+10+2*CARD


def features(o):
    if o.player!=o.decision_player or len(o.legal)<2:
        raise ValueError('Expected a non-forced decision for this seat')
    n=len(o.hands)
    p=o.player
    dm=DecisionModel(o)
    cards=dm.cards
    relative=lambda q:(q-p)%n
    zeros=np.zeros(CARD,dtype=np.float32)
    newest=max([*o.discard,*(t for h in o.hands for t in h),o.held or 0])
    def card(token,owner):
        if token is None:
            return zeros
        v=zeros.copy()
        c=cards.get(token)
        v[0]=1
        v[1]=c is not None
        v[2]=(c.value if c else dm.ev)/10
        if c:
            v[3+RANKS.index(c.rank)]=1
        v[17]=float(owner==p)
        v[18]=float(owner==dm.best)
        v[19]=dm.totals[owner]/30 if owner is not None else 0.
        for q,k in enumerate(o.knowledge):
            v[20+relative(q)]=float(token in k)
        opening=token<4*n
        age=max(0,newest-token)
        if owner is not None:
            rel=relative(owner)
            own=token in o.knowledge[owner]
            fresh=not opening and age<=n
            v[26:]=[opening, opening and token//4==owner, opening and token%4<2,
                    min(16,age)/12 if not opening else 0, fresh,token==newest,own,
                    len(o.hands[owner])/5,rel/5,owner==o.caller,
                    any(token in k for i,k in enumerate(o.knowledge) if i!=owner),
                    own and not opening, o.caller is not None and 0<rel<o.remaining,
                    (sum(t in o.knowledge[owner] for t in o.hands[owner]))/5]
        return v
    hands=[[card(t,q) for t in hand] for q,hand in enumerate(o.hands)]
    drawn=card(o.held,p)
    top=card(o.discard[-1] if o.discard else None,None)
    state=np.zeros(STATE,dtype=np.float32)
    state[PHASES.index(o.phase)]=1
    state[8+relative(o.actor)]=1
    state[15+(relative(o.caller) if o.caller is not None else 6)]=1
    margin=dm.margin(dm.totals)
    state[22:33]=[n/6,o.deck_count/54,min(o.turn,120)/60,o.remaining/5,dm.ev/10,
                  margin/10,dm.totals[p]/30,dm.totals[dm.best]/30,len(o.hands[p])/4,
                  len(o.discard)/54,any(len(h)>4 for h in hands)]
    offset=33
    for q,h in enumerate(hands):
        start=offset+relative(q)*(CARD+4)
        if h:
            state[start:start+CARD]=np.sum(h,axis=0)/len(h)
        state[start+CARD:start+CARD+4]=[1,len(h)/4,dm.totals[q]/30,
                                         sum(t not in cards for t in o.hands[q])/4]
    offset+=6*(CARD+4)
    own=other=zeros
    if o.king_targets:
        i,q,j=o.king_targets
        own,other=hands[p][i],hands[q][j]
    state[offset:]=np.concatenate([drawn,top,own,other])
    priors=dm.scores()
    high=max(priors.values())
    actions=np.zeros((len(o.legal),ACTION),dtype=np.float32)
    for k,a in enumerate(o.legal):
        row=actions[k]
        row[KINDS.index(a.kind)]=1
        left=right=zeros
        x=a.args
        if a.kind=='replace':
            left,right=hands[p][x[0]],drawn
        elif a.kind=='peek':
            left=hands[x[0]][x[1]]
        elif a.kind=='swap':
            q,i,r,j=x
            left,right=hands[q][i],hands[r][j]
            # Canonicalize self first so identical swaps are independent of absolute seat.
            if r==p or (p!=q and relative(r)<relative(q)):
                left,right=right,left
        elif a.kind=='king_peek':
            i,q,j=x
            left,right=hands[p][i],hands[q][j]
        elif a.kind=='confirm_swap':
            left,right=own,other
        elif a.kind=='snap' and x:
            left=np.sum([hands[p][i] for i in x],axis=0)
            right=top
        bias=priors[a]
        row[len(KINDS):len(KINDS)+10]=[bias/5,(bias-high)/5,bias==high,
                left[2]-right[2],left[1]*right[1],min(0,bias)/5,max(0,bias)/5,
                float(a.kind=='snap' and bool(x)),float(a.kind=='snap' and len(x)==len(hands[p])),
                margin/10 if a.kind=='call' else 0]
        row[-2*CARD:-CARD]=left
        row[-CARD:]=right
    return state,actions
