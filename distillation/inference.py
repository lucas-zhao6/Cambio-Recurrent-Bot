"""NumPy-only CPU inference. One shared Network, one Seat per player per deal."""
from pathlib import Path
import hashlib
import numpy as np
from custom_game.engine import RULES_VERSION
from .encoding import VERSION,features


def sigmoid(x):
    return 1/(1+np.exp(-np.clip(x,-70,70)))


def silu(x):
    return x*sigmoid(x)


class Network:
    def __init__(self,weights):
        self.w=weights
        self.width=weights['encoder.0.bias'].shape[0]
        for v in weights.values():
            v.setflags(write=False)

    @classmethod
    def read(cls,path,expected_sha256):
        if hashlib.sha256(Path(path).read_bytes()).hexdigest()!=expected_sha256:
            raise ValueError('Unexpected model digest')
        with np.load(path,allow_pickle=False) as d:
            if str(d['format'])!=VERSION or str(d['rules'])!=RULES_VERSION:
                raise ValueError('Model and engine versions disagree')
            return cls({k:d[k] for k in d.files if k not in ('rules','format')})

    def linear(self,x,name):
        return x @ self.w[name+'.weight'].T+self.w[name+'.bias']

    def step(self,state,actions,h):
        w=self.w
        x=silu(self.linear(state,'encoder.0'))
        gi=w['gru.weight_ih_l0'] @ x+w['gru.bias_ih_l0']
        gh=w['gru.weight_hh_l0'] @ h+w['gru.bias_hh_l0']
        ir,iz,inn=gi.reshape(3,-1)
        hr,hz,hn=gh.reshape(3,-1)
        # PyTorch GRU uses reset after the recurrent affine transformation.
        proposal=np.tanh(inn+sigmoid(ir+hr)*hn)
        h=proposal+sigmoid(iz+hz)*(h-proposal)
        repeated=np.broadcast_to(h,(len(actions),self.width))
        inp=np.concatenate([repeated,actions],axis=1)
        x=silu(self.linear(inp,'head.0'))
        x=silu(self.linear(x,'head.2'))
        return self.linear(x,'head.4')[:,0],h


class Seat:
    def __init__(self,network,seat):
        self.network=network
        self.seat=seat
        self.h=np.zeros(network.width,np.float32)
        self.last=None
        self.action=None

    def choose(self,obs):
        if self.seat!=obs.player or obs.decision_player!=self.seat or not obs.legal:
            raise ValueError('Unexpected seat or inactive decision')
        if len(obs.legal)==1:
            return obs.legal[0]
        if obs==self.last:
            return self.action
        scores,h=self.network.step(*features(obs),self.h)
        if not np.isfinite(scores).all():
            raise ValueError('Non-finite scores')
        self.h=h
        # Swapping two cards in the same hand has the same effect on the
        # score and known cards as skipping. Use the teacher's action domain.
        if obs.phase=='blind_swap':
            for i,move in enumerate(obs.legal):
                if move.kind=='swap' and move.args[0]==move.args[2]:scores[i]=-np.inf
        if obs.phase == 'call' and obs.turn >= 60:
            self.action = next(move for move in obs.legal if move.kind == 'call')
            self.last = obs
            return self.action
        # Canonical first action on a numerical tie (e.g. two exchangeable unknown cards).
        self.action=obs.legal[int(np.argmax(scores >= scores.max()-1e-5))]
        self.last=obs
        return self.action
