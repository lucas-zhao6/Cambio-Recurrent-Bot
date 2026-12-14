// Features seen by one simulated decision maker. Card faces of unknown slots
// must be masked even when another player has seen that slot.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
using U=uint8_t;
constexpr int X=34;
inline int val(int c){return c==15?0:std::min(10,c-1);}
inline int rankof(int c){return c==14?0:c;}
struct Card { U face,owner,known; };
struct View {
    int high=-1,low=11,repl=-1,unseen=-1,match=-1,second=-1,dup=-1,otherlow=11;
    int len[6]={},unk[6]={},known[6]={},drawn=0,matchval=-1;
    float scores[6]={};
    int minseat=-1;
    float x[X]={};
    View(const Card *cards,int size,int n,int p,int face,int rem,int turn){
        int byrank[15]={}, exposed=0,shown=0;
        bool action=face>=0;
        int dv=action?val(face):-2;
        for(int i=0;i<size;i++){
            auto a=cards[i]; int q=a.owner;
            len[q]++;
            bool seen=(a.known&(1<<p)), owner_knows=a.known&(1<<q);
            known[q]+=owner_knows;
            if(!seen){
                unk[q]++;
                if(q==p && unseen<0)unseen=i;
                scores[q]+=(q!=p && owner_knows)?4.3f:5.85f;
                continue;
            }
            int f=a.face,v=val(f);
            scores[q]+=v;
            if(q!=p){
                otherlow=std::min(otherlow,v);
                if(action && rankof(f)==rankof(face) && owner_knows && v>=0)exposed++;
                continue;
            }
            if(v>high || repl<0){second=high; high=v;repl=i;}
            else if(v>second)second=v;
            low=std::min(v,low);
            int r=rankof(f);
            if(action && rankof(face)==r && v>=0){match=i; matchval=std::max(matchval,v);}
            if(v>=0)dup=std::max(dup,++byrank[r]>1?byrank[r]*v:-1);
            shown+=int(a.known!=(1<<p));
        }
        float lead=999,avg=0;int rivals=0;
        for(int q=0;q<n;q++)if(q!=p){
            if(scores[q]<lead){lead=scores[q];minseat=q;}
            avg+=scores[q];rivals+=scores[q]<scores[p];
        }
        int q=minseat;
        float t[]={float(n),float(rem),float(std::min(turn,60)),float(face),float(dv),
            float(high),float(low),float(second),float(len[p]),float(unk[p]),
            float(high-dv),float(second-dv),float(dup),float(matchval),float(exposed),
            scores[p],lead,lead-scores[p],avg/(n-1),float(rivals),float(len[q]),
            float(unk[q]),float(known[q]),float(otherlow),float(shown),float(known[p]),
            float(face==8||face==9),float(face==10||face==11),float(face==12||face==13),
            float(face==14),float(high-otherlow),float(unk[p]>0?6-dv:high-dv),
            float(lead-scores[p]+high-dv),float(lead-scores[p]+6-dv)};
        static_assert(sizeof(t)==sizeof(x),"feature width");
        std::memcpy(x,t,sizeof(x));
    }
};
