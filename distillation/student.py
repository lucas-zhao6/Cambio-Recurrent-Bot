"""Small observation-only recurrent policy and exact categorical distillation."""
from dataclasses import replace
import random

import numpy as np
import torch
from torch import nn

from custom_game.engine import Action, full_deck

RANKS = ('A','2','3','4','5','6','7','8','9','10','J','Q','K','Joker')
SUITS = ('Hearts','Diamonds','Clubs','Spades','None')
PHASES = ('draw','action','peek_own','peek_other','blind_swap','king_target',
          'king_decide','snap','call','snap_window')
KINDS = ('draw','discard','replace','skip_power','peek','swap','king_peek',
         'keep','confirm_swap','snap','continue','call')
FEATURE_VERSION = 1
SLOTS = 27  # 24 hand positions, held card, top discard, empty target.


def safe_key(obs):
    # History is already filtered by the engine; text is not a model input.
    return replace(obs, history=())


def features(obs):
    """No Game, seed, token number, name, timing, or other private view enters."""
    p = obs.player; n = len(obs.names); known = obs.cards()
    relative = lambda q: (q-p) % n
    slot = lambda q,i: relative(q)*4+i
    cards = np.zeros((SLOTS,40),dtype=np.float32)

    def card_row(index,token,owner=None,position=None):
        row=cards[index];row[0]=1
        card=known.get(token)
        if card is not None:
            row[1]=1;row[2]=card.value/10
            row[3+RANKS.index(card.rank)]=1;row[17+SUITS.index(card.suit)]=1
        if owner is not None:row[22+relative(owner)]=1
        if position is not None:row[28+position]=1
        for q,k in enumerate(obs.knowledge):row[32+relative(q)]=float(token in k)
        row[38]=float(index==24);row[39]=float(index==25)

    for q,hand in enumerate(obs.hands):
        for i,t in enumerate(hand):card_row(slot(q,i),t,q,i)
    if obs.held is not None:card_row(24,obs.held)
    if obs.discard:card_row(25,obs.discard[-1])
    global_=np.zeros(96,dtype=np.float32)
    global_[PHASES.index(obs.phase)]=1
    global_[10+relative(obs.actor)]=1
    global_[16+(relative(obs.decision_player) if obs.decision_player>=0 else 6)]=1
    global_[23+(relative(obs.caller) if obs.caller is not None else 6)]=1
    for q,hand in enumerate(obs.hands):
        global_[30+relative(q)]=len(hand)/4
        global_[36+relative(q)]=sum(t in known for t in hand)/4
    global_[42:46]=[obs.deck_count/54,min(obs.turn,120)/60,obs.remaining/5,n/6]
    global_[46:65]=cards[24,3:22];global_[65:84]=cards[25,3:22]
    if obs.king_targets:
        i,q,j=obs.king_targets;global_[84+relative(q)]=1
        global_[90:92]=[(i+1)/4,(j+1)/4]
    global_[92:94]=[float(obs.held is not None),float(bool(obs.discard))]
    # Two public/private-knowledge-derived pool moments, never true hidden cards.
    remaining=[c.value for c in full_deck()]
    for card in known.values():remaining.remove(card.value)
    if remaining:global_[94:96]=[np.mean(remaining)/10,np.std(remaining)/10]
    actions=obs.legal
    a=max(1,len(actions))
    targets=np.full((a,2),26,dtype=np.int64)
    snap=np.zeros((a,24),dtype=np.float32)
    auxiliary=np.zeros((a,16),dtype=np.float32)
    mask=np.zeros(a,dtype=np.bool_)
    for k,action in enumerate(actions):
        mask[k]=True;auxiliary[k,KINDS.index(action.kind)]=1;args=action.args
        if action.kind=='replace':targets[k]=[slot(p,args[0]),24]
        elif action.kind=='discard':targets[k]=[24,25]
        elif action.kind=='peek':targets[k,0]=slot(*args)
        elif action.kind=='swap':targets[k]=[slot(*args[:2]),slot(*args[2:])]
        elif action.kind=='king_peek':targets[k]=[slot(p,args[0]),slot(args[1],args[2])]
        elif action.kind in ('keep','confirm_swap'):
            i,q,j=obs.king_targets;targets[k]=[slot(p,i),slot(q,j)]
        elif action.kind=='snap':
            for i in args:snap[k,slot(p,i)]=1;auxiliary[k,12+i]=1
            targets[k,0]=25
    if not actions:mask[0]=True  # A dummy row for unlabelled observer frames.
    return dict(cards=cards,global_=global_,targets=targets,snap=snap,auxiliary=auxiliary,mask=mask)


class Student(nn.Module):
    def __init__(self):
        super().__init__()
        self.slot_encoder=nn.Sequential(nn.Linear(40,64),nn.ReLU(),nn.Linear(64,64),nn.ReLU())
        self.frame_encoder=nn.Sequential(nn.Linear(480,128),nn.ReLU())
        self.memory=nn.GRU(128,128,batch_first=True)
        self.action_head=nn.Sequential(nn.Linear(336,128),nn.ReLU(),nn.Linear(128,1))
        # Reserved for later self-play; unused/untrained in this distillation pilot.
        self.value_head=nn.Sequential(nn.Linear(128,64),nn.ReLU(),nn.Linear(64,1))

    def encode(self,cards,global_):
        embeddings=self.slot_encoder(cards)*cards[...,0:1]
        pooled=embeddings[...,:24,:].reshape(*cards.shape[:-2],6,4,64).sum(-2)/4
        frames=self.frame_encoder(torch.cat((pooled.flatten(-2),global_),-1))
        return frames,embeddings

    def score(self,memory,embeddings,targets,snap,auxiliary):
        shape=targets.shape[:-1];a=shape[-1]
        source=embeddings.unsqueeze(-3).expand(*embeddings.shape[:-2],a,SLOTS,64)
        gathered=torch.gather(source,-2,targets.unsqueeze(-1).expand(*targets.shape,64)).flatten(-2)
        snapped=torch.einsum('...ak,...kd->...ad',snap,embeddings[...,:24,:])
        h=memory.unsqueeze(-2).expand(*memory.shape[:-1],a,128)
        return self.action_head(torch.cat((h,gathered,snapped,auxiliary),-1)).squeeze(-1)

    def forward(self,batch,hidden=None):
        frames,embeddings=self.encode(batch['cards'],batch['global_'])
        memory,hidden=self.memory(frames,hidden)
        return self.score(memory,embeddings,batch['targets'],batch['snap'],batch['auxiliary']),hidden


def log_policy(logits,mask):
    if not bool(mask.any(-1).all()):raise ValueError('Each row needs a legal action')
    return torch.log_softmax(logits.masked_fill(~mask,-1e9),-1)


def reverse_kl(logits,teacher_logp,mask):
    logp=log_policy(logits,mask)
    return (logp.exp()*(logp-teacher_logp.detach())).masked_fill(~mask,0).sum(-1)


def tensor_frame(data):
    return {k:torch.from_numpy(v).unsqueeze(0).unsqueeze(0) for k,v in data.items()}


class StudentAgent:
    """Call observe for this player's filtered view after every simulator step."""
    def __init__(self,model,seed=0,sample=False):
        self.model=model.eval();self.rng=random.Random(seed);self.sample=sample
        self.hidden=None;self.key=None;self.current=None;self.logits=None;self.updates=0

    @torch.no_grad()
    def observe(self,obs):
        key=safe_key(obs)
        if key==self.key:return False
        self.current=tensor_frame(features(obs))
        self.logits,self.hidden=self.model(self.current,self.hidden)
        self.hidden=self.hidden.detach();self.key=key;self.updates+=1
        return True

    @torch.no_grad()
    def choose(self,obs):
        self.observe(obs)
        if not obs.legal:raise ValueError('Student needs its own legal decision')
        lp=log_policy(self.logits,self.current['mask'])[0,0,:len(obs.legal)].tolist()
        if self.sample:
            index=self.rng.choices(range(len(lp)),weights=np.exp(lp).tolist(),k=1)[0]
        else:index=max(range(len(lp)),key=lp.__getitem__)
        return obs.legal[index]


def load_student(path):
    checkpoint=torch.load(path,map_location='cpu',weights_only=True)
    if checkpoint['feature_version']!=FEATURE_VERSION:raise ValueError('Unsupported feature version')
    model=Student();model.load_state_dict(checkpoint['model']);return model.eval(),checkpoint
