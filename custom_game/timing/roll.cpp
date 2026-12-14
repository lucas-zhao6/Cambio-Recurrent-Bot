// Paired information-set rollouts, with a separate observation for each future player.
#include "view.hpp"
#include <utility>

struct Tape {
    uint64_t state;
    uint32_t pick(unsigned n){
        state^=state<<13;state^=state>>7;state^=state<<17;
        return ((state>>32)*n)>>32;
    }
};
struct Policy {
    const float *play,*call;
    static int predict(const float* tree,const View& v){
        int j=0;
        while(true){
            auto r=tree+j*5;
            int f=(int)r[0];
            if(f<0)return int(r[4]);
            j=int(r[v.x[f]<=r[1]?2:3]);
        }
    }
};
struct State {
    int n,size,turn,top,left;
    Card c[54];
    U stock[54];
    Tape tape;
    int draw(){
        if(!left){
            // Retire the discard pile except for its top card.
            int count[15]={2,2,4,4,4,4,4,4,4,4,4,4,4,4,2};
            for(int i=0;i<size;i++)count[c[i].face]--;
            if(top>=0)count[top]--;
            for(int r=0;r<15;r++){
                if(count[r]<0 || left+count[r]>54)return -1;
                for(int j=0;j<count[r];j++)stock[left++]=r;
            }
            if(!left)return -1;
        }
        int i=tape.pick(left),v=stock[i];
        stock[i]=stock[--left];return v;
    }
    float score()const{
        int a[6]={};
        for(int j=0;j<size;j++)a[c[j].owner]+=val(c[j].face);
        int ties=1;
        for(int q=1;q<n;q++){
            if(a[q]<a[0])return 0;
            ties+=(a[q]==a[0]);
        }
        return 1.f/ties;
    }
    bool empty(int p)const{
        for(int j=0;j<size;j++)if(c[j].owner==p)return false;
        return true;
    }
    // Play one private replacement or discard power, then give every seat
    // its snap opportunity in turn order. Bits on each token follow swaps.
    uint64_t apply(int p,int face,int op,int i,int j){
        top=face;
        int signal=0;
        if(op==1){
            top=c[i].face;
            c[i].face=face;
            c[i].known=1<<p;
            signal=top;
        }else if(op==2){
            c[i].known|=1<<p;
            signal=c[i].face;
        }else if(op==3||op==4){
            if(op==4){
                c[i].known|=1<<p;c[j].known|=1<<p;
                signal=c[i].face+16*c[j].face;
            }
            if(op==3||val(c[i].face)>val(c[j].face)){
                std::swap(c[i].face,c[j].face);
                std::swap(c[i].known,c[j].known);
            }
        }
        int m=0,priority=-1;
        uint64_t key=signal;
        for(int b=0;b<size;b++){
            const Card a=c[b];
            if(rankof(a.face)==rankof(top) && (a.known&(1<<a.owner)) && val(a.face)>=0){
                key|=uint64_t(1)<<(8+b);
                int order=(n+a.owner-p)%n;
                if(order>=priority){priority=order;top=a.face;}
            }else c[m++]=a;
        }
        size=m;
        return key;
    }
    void act(int p,int face,int rem,const Policy& policy){
        View v(c,size,n,p,face,rem,turn);
        int choice=policy.predict(policy.play,v);
        int op=0,i=-1,j=-1;
        if(choice==1 && v.unseen>=0){op=1;i=v.unseen;}
        else if(choice==2 && v.repl>=0){
            op=1;i=v.repl;
            // Prefer the most valuable known discard, accounting for duplicates.
            if(v.dup>v.high){
                int sums[15]={};
                for(int t=0;t<size;t++)if(c[t].owner==p && (c[t].known&(1<<p))){
                    int r=rankof(c[t].face);
                    sums[r]+=val(c[t].face);
                    if(sums[r]>v.high && sums[r]>=v.dup)i=t;
                }
            }
        }else if(face==8||face==9){
            if(v.unseen>=0){op=2;i=v.unseen;}
        }else if(face==10||face==11){
            float cost=1.e8;
            for(int t=0;t<size;t++){
                auto a=c[t];int q=a.owner;
                if(q==p || (a.known&(1<<p)))continue;
                float z=v.scores[q]+((a.known&(1<<q))?0.f:1.f);
                if(z<cost){cost=z;i=t;op=2;}
            }
        }else if(face>=12){
            // A cheap proxy for target choice. Only public knowledge bits and
            // the acting player's visible ranks enter the target score.
            bool king=face==14;
            i=(v.unseen>=0 && (v.high<6 || (king && v.high==6)))?v.unseen:v.repl;
            if(i<0)i=v.unseen;
            float best=king?-1.e5f:.05f;
            for(int t=0;t<size && i>=0;t++){
                auto a=c[t];int q=a.owner;
                if(q==p)continue;
                bool seen=a.known&(1<<p);
                float x=(c[i].known&(1<<p))?val(c[i].face):6.f;
                float y=seen?val(a.face):((a.known&(1<<q))?4.05f:5.85f);
                float gain=x-y+(king && !seen?1.25f:0);
                gain+=std::max(0.f,4.f-.45f*(v.scores[q]-v.scores[v.minseat]))*.12f;
                if(gain>best){best=gain;j=t;op=king?4:3;}
            }
        }
        apply(p,face,op,i,j);
    }
    float finish(int rem,const Policy& policy,int* steps){
        // Root has already acted. rem=-1 means play continues, otherwise
        // exactly rem later seats still get a turn (including empty passes).
        int p=1;
        for(int t=0;t<82 && rem!=0;t++,p=(p+1)%n){
            turn++;
            bool active=!empty(p);
            if(active){
                int face=draw();
                if(face<0)break;
                act(p,face,std::max(rem,0),policy);
                if(steps)steps[p]++;
            }
            if(rem>0)rem--;
            else if(!active || turn>=60 || policy.predict(policy.call,View(c,size,n,p,-1,0,turn)))rem=n-1;
        }
        return score();
    }
};
extern "C" int evaluate(int n,int m,int turn,int face,int remaining,int worlds,int plans,
    const int* cards,const int* owners,const int* masks,const int* residual,const int* moves,
    const uint64_t* streams,const float* play,const float* call,float* values,uint64_t* group){
    if(face<0||face>=15||n<2||n>6||m>54||m<0||worlds<=0||plans<=0||remaining>=n)return 1;
    Policy policy={play,call};
    for(int w=0;w<worlds;w++){
        State a{};
        a.n=n;a.size=m;a.turn=turn;a.tape.state=streams[w]|1;a.top=-1;
        for(int i=0;i<m;i++){
            if(cards[w*m+i]<0||cards[w*m+i]>=15||owners[i]<0||owners[i]>=n)return 2;
            a.c[i]={U(cards[w*m+i]),U(owners[i]),U(masks[i])};
        }
        for(int f=0;f<15;f++){
            int k=residual[w*15+f];
            if(k<0||a.left+k>54)return 3;
            for(int j=0;j<k;j++)a.stock[a.left++]=f;
        }
        for(int b=0;b<plans;b++){
            State z=a;
            auto plan=moves+3*b;
            int op=plan[0],i=plan[1],j=plan[2],id=b*worlds+w;
            if(op>4 || (op>=1&&(i<0||i>=m)) || (op>=3&&(j<0||j>=m)))return 4;
            if(op<0){z.top=face;group[id]=0;}
            else group[id]=z.apply(0,face,op,i,j);
            if(remaining>=0){
                values[2*id]=values[2*id+1]=z.finish(remaining,policy,nullptr);
            }else{
                State v=z;
                values[2*id]=v.finish(-1,policy,nullptr);
                values[2*id+1]=z.finish(n-1,policy,nullptr);
            }
        }
    }
    return 0;
}
