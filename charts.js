// 원 그래프와 쌓은 막대 그래프. Rust 앱의 charts.rs와 같은 모양을 SVG로 그린다.

const NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.append(...children);
  return el;
}

export function fmtMin(min) {
  const h = Math.floor(min / 60), m = min % 60;
  if (!h) return `${m}분`;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}

// ---------- 툴팁 ----------

const tip = document.getElementById('tip');

function showTip(event, text) {
  tip.textContent = text;
  tip.hidden = false;
  const { width, height } = tip.getBoundingClientRect();
  const x = Math.min(event.clientX + 12, innerWidth - width - 8);
  const y = event.clientY - height - 12;
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${y < 8 ? event.clientY + 16 : y}px`;
}

export const hideTip = () => { tip.hidden = true; };
// 터치 화면에서는 손을 떼도 남겨 두고, 다른 곳을 누르거나 화면을 밀면 감춘다.
addEventListener('scroll', hideTip, { passive: true });
addEventListener('pointerdown', (e) => { if (!e.target.closest('[data-tip]')) hideTip(); });

function withTip(el, text, onChange = () => {}) {
  el.dataset.tip = '';
  for (const type of ['pointermove', 'pointerdown']) {
    el.addEventListener(type, (e) => { onChange(true); showTip(e, text); });
  }
  el.addEventListener('pointerleave', (e) => {
    onChange(false);
    if (e.pointerType === 'mouse') hideTip();
  });
  return el;
}

// ---------- 원 그래프 ----------

export function pie(box, values, names) {
  const size = 220, c = size / 2, r = c - 2;
  const total = values.reduce((a, b) => a + b, 0);
  const root = svg('svg', { width: size, height: size, role: 'img', 'aria-label': '업무별 시간 비율' });
  if (!total) {
    root.append(
      svg('circle', { cx: c, cy: c, r, class: 'empty' }),
      svg('text', { x: c, y: c + 4, 'text-anchor': 'middle' }, '기록 없음'));
  }
  // 12시 방향에서 시계 방향으로.
  const point = (part) => {
    const a = 2 * Math.PI * part / total - Math.PI / 2;
    return `${c + r * Math.cos(a)} ${c + r * Math.sin(a)}`;
  };
  let acc = 0;
  values.forEach((v, i) => {
    if (!v) return;
    const slice = v === total
      ? svg('circle', { cx: c, cy: c, r, class: `g${i}` })
      : svg('path', { class: `g${i}`, d: `M${c} ${c}L${point(acc)}A${r} ${r} 0 ${v * 2 > total ? 1 : 0} 1 ${point(acc + v)}Z` });
    root.append(withTip(slice, `${names[i]}\n${fmtMin(v)} · ${Math.round(100 * v / total)}%`));
    acc += v;
  });
  box.replaceChildren(root);
}

// ---------- 쌓은 막대 그래프 ----------

function axisLabel(m) {
  if (!m) return '0';
  if (m % 60 === 0) return `${m / 60}h`;
  return m > 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

/** 막대마다 [상위1, 상위2, 상위3, 기타] 분 수를 아래부터 쌓는다. */
export function bars(box, buckets, names, xLabel, bucketName) {
  const width = box.clientWidth, height = 300;
  const left = 44, right = width - 4, topY = 8, bottom = height - 20;
  const max = Math.max(0, ...buckets.map((b) => b.reduce((x, y) => x + y, 0)));
  const step = max <= 120 ? 30 : max <= 600 ? 60 : 120;
  const top = Math.max(step, Math.ceil(max / step) * step);
  const y = (m) => bottom - (bottom - topY) * m / top;
  const root = svg('svg', { width, height, role: 'img', 'aria-label': '기간별 작업 시간' });

  const slot = (right - left) / buckets.length;
  const bands = buckets.map((_, i) =>
    svg('rect', { class: 'band', x: left + slot * i, y: topY, width: slot, height: bottom - topY }));
  root.append(...bands);
  for (let m = 0; m <= top; m += step) {
    root.append(
      svg('line', { class: 'grid', x1: left, x2: right, y1: y(m), y2: y(m) }),
      svg('text', { x: left - 6, y: y(m) + 4, 'text-anchor': 'end' }, axisLabel(m)));
  }

  const barWidth = Math.min(24, Math.max(2, slot * 0.7));
  buckets.forEach((b, i) => {
    const x = left + slot * (i + 0.5) - barWidth / 2;
    const last = b.findLastIndex((v) => v > 0);
    let acc = 0;
    b.forEach((v, g) => {
      if (!v) return;
      // 조각 사이 2px 틈. 맨 위 조각만 위쪽을 둥글게.
      const y0 = y(acc) - (acc ? 2 : 0), y1 = y(acc + v);
      acc += v;
      const h = y0 - y1;
      if (h <= 0) return;
      const q = g === last ? Math.min(4, h, barWidth / 2) : 0;
      root.append(svg('path', {
        class: `g${g}`,
        d: `M${x} ${y0}V${y1 + q}Q${x} ${y1} ${x + q} ${y1}H${x + barWidth - q}Q${x + barWidth} ${y1} ${x + barWidth} ${y1 + q}V${y0}Z`,
      }));
    });
    const label = xLabel(i);
    if (label) root.append(svg('text', { x: left + slot * (i + 0.5), y: bottom + 15, 'text-anchor': 'middle' }, label));
  });

  // 막대보다 넓은 투명한 칸이 마우스와 손가락을 받는다.
  buckets.forEach((b, i) => {
    const total = b.reduce((p, q) => p + q, 0);
    const lines = b.flatMap((v, g) => (v ? [`${names[g]}  ${fmtMin(v)}`] : []));
    const hit = svg('rect', { x: left + slot * i, y: topY, width: slot, height: height - topY, fill: 'transparent' });
    root.append(withTip(hit, [`${bucketName(i)} · ${fmtMin(total)}`, ...lines].join('\n'), (on) => {
      for (const band of bands) band.classList.toggle('on', on && band === bands[i]);
    }));
  });
  box.replaceChildren(root);
}
