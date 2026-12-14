'use strict';

const SerialChart = (() => {
  const namespace = 'http://www.w3.org/2000/svg';
  const left = 88, right = 730, top = 24, bottom = 250;
  const fraction = (value, lo, hi) => {
    const step = hi - lo;
    if (!step) { return 0.5; }
    if (Number.isFinite(step)) { return (value - lo) / step; }
    return (value / 2 - lo / 2) / (hi / 2 - lo / 2);
  };

  function create(svg, { xmin, xmax, ymin, ymax, xLabel, yLabel, formatY }) {
    svg.replaceChildren();
    const plot = (tag, attrs, label) => {
      const el = document.createElementNS(namespace, tag);
      for (const [key, value] of Object.entries(attrs)) { el.setAttribute(key, value); }
      if (label !== undefined) { el.textContent = label; }
      svg.append(el);
      return el;
    };
    const tick = (lo, hi, f) => Number((lo * (1 - f) + hi * f).toPrecision(6)).toString();
    const x = value => left + fraction(value, xmin, xmax) * (right - left);
    const y = value => bottom - fraction(value, ymin, ymax) * (bottom - top);
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const u = left + f * (right - left), v = bottom - f * (bottom - top);
      plot('line', { x1: left, x2: right, y1: v, y2: v, class: 'chart-grid' });
      plot('line', { x1: u, x2: u, y1: top, y2: bottom, class: 'chart-grid' });
      if (xmin !== xmax || f === 0.5) { plot('text', { x: u, y: 274, 'text-anchor': 'middle' }, tick(xmin, xmax, f)); }
      if (ymin !== ymax || f === 0.5) {
        const label = tick(ymin, ymax, f);
        plot('text', { x: left - 9, y: v + 4, 'text-anchor': 'end' }, formatY ? formatY(label) : label);
      }
    }
    plot('path', { d: 'M88 24V250H730', class: 'chart-axes' });
    plot('text', { x: 16, y: 16 }, yLabel);
    plot('text', { x: 409, y: 300, 'text-anchor': 'middle' }, xLabel);
    return { plot, x, y, left, right, top, bottom };
  }

  function series(chart, points, name) {
    const counts = new Map();
    for (const { segment, value } of points) {
      if (value !== null) { counts.set(segment, (counts.get(segment) || 0) + 1); }
    }
    const commands = [];
    let previous = null;
    for (const point of points) {
      if (point.value === null) { previous = null; continue; }
      const verb = previous && point.segment === previous.segment ? 'L' : 'M';
      commands.push(verb + chart.x(point.time).toFixed(2) + ' ' + chart.y(point.value).toFixed(2));
      previous = point;
    }
    chart.plot('path', { d: commands.join(' '), class: 'speed-line ' + name, 'data-series': name });
    for (const [index, point] of points.entries()) {
      if (point.value === null) { continue; }
      const isolated = points[index - 1]?.value == null && points[index + 1]?.value == null;
      if (points.length <= 40 || counts.get(point.segment) === 1 || isolated) {
        chart.plot('circle', { cx: chart.x(point.time), cy: chart.y(point.value), r: 3.4, class: 'speed-dot ' + name });
      }
    }
  }
  return { create, series };
})();
