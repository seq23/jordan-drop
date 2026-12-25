// Draws the three picture shapes from the box's own photo, so she can download them or keep them in her shop.
const box = document.querySelector('[data-mockup]');

function wrap(g, text, width) {
  const out = [];
  let line = '';
  for (const word of String(text).split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > width) {
      out.push(line);
      line = word;
    } else line = next;
  }
  if (line) out.push(line);
  return out.slice(0, 3);
}

function draw(canvas, img, d) {
  const w = canvas.width;
  const h = canvas.height;
  const g = canvas.getContext('2d');
  g.fillStyle = '#f7f1e8';
  g.fillRect(0, 0, w, h);
  const photoH = h - 360;
  const scale = Math.max(w / img.width, photoH / img.height);
  g.save();
  g.beginPath();
  g.rect(0, 0, w, photoH);
  g.clip();
  g.drawImage(img, (w - img.width * scale) / 2, (photoH - img.height * scale) / 2, img.width * scale, img.height * scale);
  g.restore();
  g.fillStyle = '#1f1a17';
  g.textAlign = 'center';
  g.font = '700 64px system-ui, sans-serif';
  wrap(g, d.line, w - 120).forEach((text, i) => g.fillText(text, w / 2, photoH + 90 + i * 72, w - 120));
  g.font = '500 40px system-ui, sans-serif';
  g.fillText(`${d.price}  |  ${d.store}`, w / 2, h - 48, w - 120);
}

const png = (canvas) => new Promise((done) => canvas.toBlob(done, 'image/png'));

function start(img) {
  for (const canvas of box.querySelectorAll('canvas[data-shape]')) {
    draw(canvas, img, box.dataset);
    const shape = canvas.dataset.shape;
    const down = box.querySelector(`[data-down="${shape}"]`);
    const keep = box.querySelector(`[data-keep="${shape}"]`);
    const said = box.querySelector(`[data-said="${shape}"]`);
    png(canvas).then((blob) => {
      if (!blob) return;
      down.href = URL.createObjectURL(blob);
      down.hidden = false;
    });
    keep.hidden = false;
    keep.addEventListener('click', async () => {
      keep.disabled = true;
      said.textContent = 'Saving...';
      const body = new FormData();
      body.set('csrf', box.dataset.csrf);
      body.set('shape', shape);
      body.set('file', await png(canvas), `${shape}.png`);
      let ok = false;
      try {
        const res = await fetch(box.dataset.save, { method: 'POST', body });
        ok = res.ok && (await res.json()).ok === true;
      } catch {
        ok = false;
      }
      said.textContent = ok ? 'Saved in your shop.' : 'That did not save. Try again.';
      keep.disabled = false;
    });
  }
}

if (box) {
  const img = new Image();
  img.onload = () => start(img);
  img.onerror = () => { box.querySelector('[data-broken]').hidden = false; };
  img.src = box.dataset.photo;
}
