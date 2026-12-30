(() => {
    const motion = document.getElementById('motion-toggle');
    if (motion) {
        const preference = matchMedia('(prefers-reduced-motion: reduce)');
        const toggle = paused => {
            document.body.classList.toggle('paused', paused);
            motion.title = (paused ? 'Play' : 'Pause') + ' title animation';
            motion.setAttribute('aria-label', motion.title);
            motion.querySelector('use').setAttribute('href', paused ? '#play-icon' : '#pause-icon');
        };
        let paused = preference.matches;
        try { paused ||= localStorage.getItem('cambio-pause-title') === '1'; } catch {}
        toggle(paused);
        motion.onclick = () => {
            paused = !paused;
            toggle(paused);
            try { localStorage.setItem('cambio-pause-title', paused ? '1' : '0'); } catch {}
        };
        const fan = document.querySelector('.fan');
        const tilt = (x,y) => {
            fan.style.setProperty('--yaw', x + 'deg');
            fan.style.setProperty('--fan-pitch', y + 'deg');
        };
        fan.onpointermove = e => {
            if (paused || e.pointerType === 'touch') return;
            const r = fan.getBoundingClientRect();
            tilt((e.clientX - r.left - r.width/2) * .026, (r.top + r.height/2 - e.clientY) * .05);
        };
        fan.onpointerleave = () => tilt(0,0);
    }

    // Two-pixel steps give the rail the same edge treatment as the printed backs.
    // Only the rim is painted. The felt, players and controls remain ordinary DOM.
    const rim = document.getElementById('rim');
    const ctx = rim.getContext('2d');
    if (!ctx) return;
    function paint() {
        if (!rim.clientWidth) return;
        const w = rim.width = Math.round(rim.clientWidth / 2);
        const h = rim.height = Math.round(rim.clientHeight / 2);
        const narrow = matchMedia('(max-width:620px)').matches;
        const cx = w/2, cy = h/2 - 3, rx = cx-10, ry = cy-10;
        const radius = narrow ? .72 : 1;
        function edge(px, py, inset, yShift=0) {
            const ax = rx - inset, ay = ry - inset;
            const y = Math.max(0, Math.abs(py-cy-yShift) - ay*(1-radius));
            return ((px-cx)/ax)**2 + (y/(ay*radius))**2 <= 1;
        }
        const layers = [
            [-8,6,'#041720'],[-7,5,'#0b2535'],[-6,4,'#244149'],[-6,3,'#0c1c2a'],
            [-8,0,'#061820'],[-6,0,'#96633c'],[-5,0,'#ffdd8a'],[-4,0,'#253f51'],
            [-3,0,'#0b2439'],[2,0,'#1f5962'],[3,0,'#ffd276'],[4,0,'#72412b'],
            [5,0,'#082b30'],[7,0,'#438672']
        ];
        for (let y=0;y<h;y++) {
            for (let x=0;x<w;x++) {
                if (edge(x,y,8)) continue;
                for (let i=layers.length-1;i>=0;i--) {
                    const [inset,shift,color] = layers[i];
                    if (!edge(x,y,inset,shift)) continue;
                    ctx.fillStyle = color;
                    ctx.fillRect(x,y,1,1);
                    break;
                }
            }
        }
        // Tiny brass and enamel inlays cut into the dark band.
        for (let n=0; n<32; n++) {
            const angle = Math.PI * n / 16;
            const x = Math.round(cx + (rx+1)*Math.cos(angle));
            const y = Math.round(cy + (ry+1)*(radius*Math.sin(angle)+(1-radius)*Math.sign(Math.sin(angle))));
            ctx.fillStyle = n%2 ? '#eda44d' : '#78cdb2';
            ctx.fillRect(x-1,y,3,1); ctx.fillRect(x,y-1,1,3);
            ctx.fillStyle = '#fff2b1'; ctx.fillRect(x,y,1,1);
        }
        rim.parentElement.classList.add('painted');
    }
    new ResizeObserver(paint).observe(rim);
})();
