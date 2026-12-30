/* A seat stays mounted while names, connection status and host controls change.
   Each 160 x 200 canvas has its lens at (80,150), on the table rail. */
const SeatProjector = (() => {
    const deck = document.currentScript?.dataset.deck || '/static/arcade/deck/';
    const portraits = ['hearts-k', 'clubs-q', 'spades-j', 'diamonds-q', 'clubs-j', 'joker'];
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const surfaces = new Map();
    const textures = new Map();
    const live = new Set();
    const lensY = 150;
    const turn = Math.PI * 2;
    const still = () => reduced.matches || document.body.classList.contains('paused');

    function layer(w = 160, h = 200) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c.getContext('2d');
    }

    // Orthographic projection of a lathed housing. Build the three finishes
    // once on a coarser grid to match the stepped edge of the table.
    function housing(mode) {
        if (surfaces.has(mode)) return surfaces.get(mode);
        const g = layer(80, 100);
        const lit = mode !== 'off';
        const gold = mode === 'gold';
        const lamp = !lit ? '#567d80' : gold ? '#ffdc76' : '#65fff2';
        const light = !lit ? '#1b3c4c' : gold ? '#cf8331' : '#168b95';
        const brass = ['#80502a','#f8c964','#ffecaa','#c9823b','#ffc362','#ffde8e','#aa693e'];
        const alloy = ['#172936','#3b6170','#688c8b','#244252','#122838','#41636a','#192c43'];
        const edge = '#06161f';
        const sin = .29;
        function disc(radius, y, color, depth = 0, side = alloy) {
            const fill = g.createLinearGradient(40-radius,0,40+radius,0);
            side.forEach((c,i) => fill.addColorStop([0,.09,.18,.31,.62,.88,1][i],c));
            // The visible wall runs from the front lip to the lower rim.
            for (let x=-radius; x<=radius; x++) {
                const z = Math.round(Math.sqrt(radius*radius-x*x)*sin);
                g.fillStyle = color;
                g.fillRect(40+x,y-z,1,2*z+1);
                if (depth) {
                    g.fillStyle = fill;
                    g.fillRect(40+x,y+z+1,1,depth);
                }
            }
        }
        function arc(radius, y, start, end, color, thickness = 1) {
            g.fillStyle = color;
            for (let t=start; t<end; t+=.015) {
                g.fillRect(40+Math.round(radius*Math.cos(t)),y+Math.round(sin*radius*Math.sin(t)),thickness,thickness);
            }
        }
        disc(30, 87, edge);
        disc(29, 84, edge, 2, brass);
        disc(31, 82, edge);
        disc(29, 79, edge, 4);
        disc(31, 77, edge);
        disc(30, 76, '#152737', 1, brass);
        disc(31, 74, edge);
        disc(29, 74, '#527576', 1);
        disc(28, 74, '#203949');
        disc(24, 74, edge);
        disc(22, 74, '#966435');
        disc(21, 74, '#d9ac5e');
        disc(20, 74, '#101e32');
        disc(17, 75, '#285263');
        disc(16, 75, '#061824');
        disc(12, 75, light);
        disc(9, 75, lit ? lamp : '#102735');
        disc(5, 75, lit ? '#fffdd9' : '#264956');
        for (let i=0; i<8; i++) {
            const t = i * turn / 8;
            arc(26,74,t-.13,t+.13,'#d29c55');
            arc(26,73,t-.09,t+.09,'#ffe39a');
            arc(18,74,t+.25,t+.55,lamp);
        }
        // Front panel with vents and a recessed power light.
        for (const x of [-23,-20,-17,17,20,23]) {
            const y = 79 + Math.round(Math.sqrt(29*29-x*x)*sin);
            g.fillStyle=edge; g.fillRect(40+x,y,2,4);
        }
        g.fillStyle=edge; g.fillRect(32,85,17,6);
        g.fillStyle=light; g.fillRect(34,86,13,3);
        g.fillStyle=lamp; g.fillRect(35,87,11,1);
        if (lit) {
            g.fillStyle='#ffffdf'; g.fillRect(38,87,5,1);
        }
        surfaces.set(mode, g.canvas);
        return g.canvas;
    }

    // Sample just the illustration from the supplied card. Remove paper
    // connected to the edges, leaving the same cream in faces and hair intact.
    function foil(img, index) {
        const g = layer(104,108);
        g.drawImage(img,20,45,104,108,0,0,104,108);
        // The corner suit pips graze the top left of this crop.
        g.clearRect(0,0,9,8);
        const pixels = g.getImageData(0,0,104,108);
        const rgba = pixels.data;
        const stack = [];
        function visit(i) {
            if (i < 0 || i >= 104*108) return;
            const p = 4*i;
            if (!rgba[p+3] || rgba[p]<193 || rgba[p+1]<182 || rgba[p+2]<147) return;
            rgba[p+3]=0;
            stack.push(i);
        }
        for (let y=0; y<108; y++) { visit(y*104); visit(y*104+103); }
        for (let x=0; x<104; x++) { visit(x); visit(107*104+x); }
        while (stack.length) {
            const i = stack.pop();
            if (i%104) visit(i-1);
            if (i%104<103) visit(i+1);
            visit(i-104);
            visit(i+104);
        }

        // A diagonal interference pattern follows the highlights. Ink stays
        // deep blue so small details survive both the glow and scan lines.
        for (let p=0; p<rgba.length; p+=4) {
            if (!rgba[p+3]) continue;
            const x = p/4%104, y = Math.floor(p/416);
            const luma = (rgba[p]*.3 + rgba[p+1]*.55 + rgba[p+2]*.15)/255;
            const phase = (x+y*.68)*.062 + Math.sin(y*.07)*.65 + index*.93;
            const color = [132+120*Math.sin(phase),159+86*Math.sin(phase+2.1),193+57*Math.sin(phase+4.2)];
            const shine = Math.sin(phase*2.1)*.14+.76;
            for (let k=0; k<3; k++) {
                const ink = [2,21,41][k];
                rgba[p+k] = ink + rgba[p+k]*.53 + luma*color[k]*shine + Math.sqrt(luma)*[0,24,39][k];
            }
            rgba[p+3] = 252 * Math.min(1,(108-y)/10);
        }
        g.putImageData(pixels,0,0);

        const face = layer(120,124);
        for (const [x,y] of [[-2,0],[2,0],[0,-2],[0,2]]) face.drawImage(g.canvas,8+x,8+y);
        face.globalCompositeOperation='source-in';
        const edge=face.createLinearGradient(0,0,110,60);
        edge.addColorStop(0,'#ff8fd9'); edge.addColorStop(.5,'#bdffff'); edge.addColorStop(1,'#52edff');
        face.fillStyle=edge; face.fillRect(0,0,120,124);
        face.globalCompositeOperation='source-over';
        face.drawImage(g.canvas,8,8);
        face.globalCompositeOperation='source-atop';
        face.fillStyle='#031b3547';
        for(let y=0;y<124;y+=4) face.fillRect(0,y,120,1);
        const glow = layer(160,160);
        glow.shadowColor='#51f9f8'; glow.shadowBlur=15;
        glow.drawImage(face.canvas,20,18);
        return {face:face.canvas, glow:glow.canvas};
    }

    function texture(index) {
        if (!textures.has(index)) {
            const img = new Image();
            img.src = deck + portraits[index] + '.webp';
            textures.set(index, img.decode().then(()=>foil(img,index)));
        }
        return textures.get(index);
    }

    function beam(g, gold, age, wave) {
        const strength = Math.min(1,age/150);
        const tint = gold ? '255,205,85' : '65,251,255';
        g.save();
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = strength;
        const halo = g.createRadialGradient(80,146,1,80,146,42);
        halo.addColorStop(0, 'rgba('+tint+',.52)');
        halo.addColorStop(1, 'rgba('+tint+',0)');
        g.fillStyle=halo;
        g.fillRect(28,98,104,104);
        const shaft = g.createLinearGradient(0,80,0,lensY);
        shaft.addColorStop(0, 'rgba('+tint+',0)');
        shaft.addColorStop(.65, 'rgba('+tint+',.21)');
        shaft.addColorStop(1, 'rgba('+tint+',.66)');
        g.fillStyle=shaft;
        g.beginPath();
        g.moveTo(14,80); g.lineTo(146,80); g.lineTo(91,lensY); g.lineTo(69,lensY);
        g.closePath(); g.fill();
        g.strokeStyle=shaft;
        g.globalAlpha = strength*.72;
        for (const dx of [-60,-41,-14,12,33,59]) {
            g.beginPath(); g.moveTo(80+dx,80); g.lineTo(80+dx*.2,lensY); g.stroke();
        }
        // A pulse leaves the lens just before it crosses the portrait.
        const pulse = age < 390 ? age/390 : wave*3.5;
        if (pulse < 1) {
            g.globalAlpha = Math.sin(pulse*Math.PI)*.85;
            g.strokeStyle = gold ? '#ffda7d' : '#83fff5';
            g.lineWidth = 2;
            g.beginPath();
            g.ellipse(80,lensY-pulse*40,15+32*pulse,5+6*pulse,0,0,turn);
            g.stroke();
        }
        g.fillStyle=gold ? '#ffed95' : '#b5fff8';
        for (let i=0;i<13;i++) {
            const v = (age/1800 + i*.383)%1;
            const x = 80+Math.sin(i*27)*(23+v*60);
            g.globalAlpha = strength*Math.sin(v*Math.PI)*.9;
            g.fillRect(Math.round(x),Math.round(147-v*119),2,2);
        }
        g.restore();
    }

    function project(g, art, age, wave, phase) {
        // The opening scan travels up from the emitter. Later waves only
        // refract the narrow strip currently passing through the image.
        const reveal = Math.min(1,Math.max(0,(age-90)/490));
        if (!reveal) return;
        const y = Math.round(4+Math.sin(age*.0023+phase)*2);
        const cut = Math.floor((1-reveal)*124);
        const line = cut || (wave<1 ? 140-wave*158 : null);
        g.save();
        if (cut) { g.beginPath(); g.rect(0,y+cut,160,132); g.clip(); }
        g.globalAlpha=.59; g.drawImage(art.glow,0,y-18);
        g.globalAlpha=.98;
        if (line===null) {
            g.drawImage(art.face,20,y);
        } else {
            for(let row=0;row<124;row+=2) {
                const d = row-line;
                const amount = Math.max(0,1-Math.abs(d)/18);
                const offset = Math.round(amount*amount*Math.sin(d*.45)*(cut?13:9));
                g.drawImage(art.face,0,row,120,2,20+offset,y+row,120,2);
            }
            g.globalCompositeOperation='lighter';
            if (!cut) {
                const from = Math.max(0,Math.round(line)-7);
                const height = Math.min(13,124-from);
                if (height>0) {
                    g.globalAlpha=.42;
                    g.drawImage(art.face,0,from,120,height,22,y+from,120,height);
                }
            }
            g.fillStyle = cut ? '#bfffff' : '#81f9ff75';
            g.fillRect(30,y+Math.round(line),100,cut?3:1);
        }
        g.restore();
    }

    // One clock for all occupied seats. Nothing runs while the lobby is
    // empty or hidden, or when the viewer has opted out of motion.
    let frame = 0, previous = 0;
    function tick(now) {
        frame = 0;
        if (document.hidden || still()) return;
        if (now-previous >= 1000/30) {
            previous=now;
            for (const seat of live) seat.paint(now);
        }
        if (live.size) frame=requestAnimationFrame(tick);
    }
    function refresh() {
        if (document.hidden) return;
        for (const seat of live) seat.paint(performance.now(),true);
        if (!frame && live.size && !still()) frame=requestAnimationFrame(tick);
    }
    document.addEventListener('visibilitychange',refresh);
    reduced.addEventListener('change',refresh);

    return class Projector {
        constructor(canvas) {
            this.canvas = canvas;
            this.g = canvas.getContext('2d');
            if (this.g) {
                this.g.imageSmoothingEnabled = false;
                this.paint();
            }
        }

        // Confirming a preview keeps its portrait and the current scan in flight.
        set(portrait, self=false) {
            if (this.portrait === portrait && this.gold === self) return;
            this.portrait = portrait;
            this.gold = self;
            this.art = null;
            live.delete(this);
            this.canvas.style.backgroundImage = '';
            if (this.g) this.paint();
            if (portrait == null) return;

            const fallback = () => {
                if (this.portrait !== portrait) return;
                this.canvas.style.backgroundImage = 'url('+deck+portraits[portrait]+'.webp)';
            };
            if (!this.g) return fallback();
            texture(portrait).then(art => {
                // A player can leave before their card has finished decoding.
                if (this.portrait !== portrait) return;
                this.art = art;
                this.phase = Math.random()*turn;
                this.start = performance.now();
                this.nextWave = this.start + 3200 + Math.random()*5000;
                live.add(this);
                this.paint(this.start,still());
                if (!frame && !still()) frame=requestAnimationFrame(tick);
            },fallback);
        }

        paint(now, stationary=false) {
            const g = this.g;
            g.clearRect(0,0,160,200);
            g.drawImage(housing(!this.art ? 'off' : this.gold ? 'gold' : 'aqua'),0,0,160,200);
            if (!this.art) return;
            const age = stationary ? 1200 : Math.max(0,now-this.start);
            if (now > this.nextWave+740) this.nextWave = now+4500+Math.random()*6500;
            const wave = !stationary && now>this.nextWave ? (now-this.nextWave)/740 : 1;
            beam(g,this.gold,age,wave);
            project(g,this.art,age,wave,this.phase);
        }
    };
})();
