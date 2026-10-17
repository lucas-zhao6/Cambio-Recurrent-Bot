"""Paired local evaluation. No production, cluster jobs, or hidden policy inputs."""
import sys,json,time,random,argparse
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from custom_game.engine import Game,Action
from custom_game.policies import HeuristicAgent,win_credit
from custom_game.rollout import POMCPAgent
from custom_game.rollout_baseline import RolloutAgent
from custom_game.belief import sample_world
OUT=None

def bot(kind,seed):
    if kind=='flat':return RolloutAgent(seed=seed)
    if kind=='tree':return POMCPAgent(seed=seed)
    return HeuristicAgent('balanced')

def play(seed,players,seat,kind):
    g=Game(tuple(f'P{i}' for i in range(players)),seed=seed,record=False)
    policies=[HeuristicAgent(('balanced','aggressive','cautious')[p%3]) for p in range(players)]
    policies[seat]=bot(kind,seed*17+seat)
    latencies=[];fallbacks=0;decisions=0;total=0
    while g.phase!='over':
        p=g.decision_player;obs=g.observation(p,False)
        start=time.perf_counter();a=policies[p].choose(obs);elapsed=time.perf_counter()-start
        if p==seat and len(obs.legal)>1:
            decisions+=1;latencies.append(elapsed)
            fallbacks+=getattr(policies[p],'last_fallback',None) is not None
        g.step(a);total+=1
        if total>3000:raise RuntimeError('Nonterminating evaluation game')
    return dict(seed=seed,players=players,seat=seat,kind=kind,credit=win_credit(g.winners(),seat),
                score=g.scores()[seat],steps=total,decisions=decisions,fallbacks=fallbacks,
                max_seconds=max(latencies,default=0),decision_seconds=latencies)

def tail(game,action,root,style_index=0):
    policies=[HeuristicAgent('balanced' if p==root else ('aggressive','cautious','disruptive')[(style_index+p)%3]) for p in range(len(game.names))]
    game.step(action);steps=1
    while game.phase!='over':
        p=game.decision_player;game.step(policies[p].choose(game.observation(p,False)));steps+=1
        if steps>1000:raise RuntimeError('Evaluation trajectory did not finish')
    return win_credit(game.winners(),root)

def evaluate(obs,actions,samples,seed):
    rng=random.Random(seed);rewards={a:[] for a in actions}
    for i in range(samples):
        world=sample_world(obs,rng)
        for a in actions:rewards[a].append(tail(world.clone(),a,obs.player,i))
    return rewards

def frames(players,count):
    result=[]
    for seed in range(700,900):
        g=Game(tuple(f'P{i}' for i in range(players)),seed=seed,record=False)
        styles=[HeuristicAgent(('balanced','aggressive','cautious')[i%3]) for i in range(players)]
        selected=set()
        while g.phase!='over':
            p=g.decision_player;obs=g.observation(p,False)
            if 2<=len(obs.legal)<=29 and obs.phase not in selected and (seed+g.turn)%3==0:
                result.append((seed,obs));selected.add(obs.phase)
                if len(result)>=count:return result
            g.step(styles[p].choose(obs))
    raise RuntimeError('Not enough observation frames')

def save(name,rows):
    (OUT/name).write_text(json.dumps(rows,indent=2))

def main():
    global OUT
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode',choices=('games','decisions','large'))
    parser.add_argument('--output',type=Path,default=Path('/tmp/cambio-search-evaluation'))
    args=parser.parse_args();mode=args.mode;OUT=args.output
    OUT.mkdir(parents=True,exist_ok=True)
    if mode=='games':
        rows=[]
        for players in (2,3,6):
            for seed in range(1001,1009):
                for seat in (0,players-1):
                    for kind in ('base','flat','tree'):
                        row=play(seed,players,seat,kind);rows.append(row)
                        print(json.dumps({k:v for k,v in row.items() if k!='decision_seconds'}),flush=True)
                        save('search-strength-games.json',rows)
    elif mode=='large':
        rows=[]
        for players,size in ((2,20),(3,12),(6,8)):
            for phase in ('action','blind_swap','king_target'):
                seed=71+players
                while True:
                    g=Game(tuple(f'P{i}' for i in range(players)),seed=seed,record=False)
                    rank={'action':'2','blind_swap':'J','king_target':'K'}[phase]
                    targets=[t for t in g.deck if g.values[t].rank==rank and (rank!='K' or g.values[t].suit=='Clubs')]
                    if targets:break
                    seed+=1
                t=targets[0];g.deck.remove(t);g.deck.append(t);g.step(Action('draw'))
                for h in g.hands:
                    while len(h)<size:h.append(g.deck.pop())
                # Public faces at appended slots model remembered failed snaps.
                # Remaining penalty cards remain unknown to every observer.
                for h in g.hands:g.reveal(h[-2])
                if phase!='action':g.step(Action('discard'))
                obs=g.observation(0,False);selected={};diagnostics={}
                for kind in ('base','flat','tree'):
                    policy=bot(kind,seed);start=time.perf_counter();selected[kind]=policy.choose(obs)
                    es=getattr(policy,'last_estimates',())
                    trials=[getattr(e,'trials',getattr(e,'visits',0)) for e in es]
                    chosen=next((e for e in es if e.action==selected[kind]),None)
                    diagnostics[kind]=dict(seconds=time.perf_counter()-start,completed=sum(trials),
                        evaluated=sum(t>0 for t in trials),chosen_trials=getattr(chosen,'trials',getattr(chosen,'visits',0)),
                        fallback=getattr(policy,'last_fallback',None))
                holdout=evaluate(obs,list(dict.fromkeys(selected.values())),128,seed*799+size)
                row=dict(players=players,size=size,phase=phase,candidates=len(obs.legal),diagnostics=diagnostics,
                         actions={k:[a.kind,list(a.args)] for k,a in selected.items()},
                         credit={k:sum(holdout[a])/128 for k,a in selected.items()},
                         paired_rewards={k:holdout[a] for k,a in selected.items()})
                rows.append(row);print(json.dumps({k:v for k,v in row.items() if k!='paired_rewards'}),flush=True)
                save('search-strength-large.json',rows)
    elif mode=='decisions':
        rows=[]
        for players in (2,3,6):
            for index,(seed,obs) in enumerate(frames(players,12)):
                selected={k:bot(k,seed+index).choose(obs) for k in ('base','flat','tree')}
                start=time.perf_counter();reference=evaluate(obs,obs.legal,36,seed*113+index)
                means={a:sum(v)/len(v) for a,v in reference.items()};best=max(means.values())
                tied=[a for a in obs.legal if means[a]==best]
                selected['exhaustive']=selected['base'] if selected['base'] in tied else tied[0]
                reference_seconds=time.perf_counter()-start
                # Held-out independent worlds, common to the selected actions.
                holdout=evaluate(obs,list(dict.fromkeys(selected.values())),128,seed*917+index)
                row=dict(players=players,seed=seed,index=index,phase=obs.phase,candidates=len(obs.legal),reference_seconds=reference_seconds,
                         actions={k:[a.kind,list(a.args)] for k,a in selected.items()},
                         credit={k:sum(holdout[a])/128 for k,a in selected.items()},
                         paired_rewards={k:holdout[a] for k,a in selected.items()})
                rows.append(row);print(json.dumps({k:v for k,v in row.items() if k!='paired_rewards'}),flush=True)
                save('search-strength-decisions.json',rows)

if __name__=='__main__':main()
