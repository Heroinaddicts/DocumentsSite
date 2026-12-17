(function () {
  'use strict';

  const lines = {
    sidebar: 'M3 3h18v18H3zM10 3v18',
    panels: 'M3 3h18v18H3zM3 9h18M9 9v12',
    book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
    plus: 'M5 12h14M12 5v14',
    grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    fold: 'M7 3l5 5 5-5M7 21l5-5 5 5M3 12h18',
    expand: 'M7 8l5-5 5 5M7 16l5 5 5-5M3 12h18',
    down: 'M6 9l6 6 6-6',
    right: 'M9 6l6 6-6 6',
    folder: 'M2 7q0-2 2-2h5l2 2h9q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z',
    open: 'M2 18V6q0-2 2-2h5l2 2h8q2 0 2 2M2 18l2-7h19l-2 7q-.6 2-2 2H4q-2 0-2-2z',
    box: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
    pen: 'M4 15 16 3q1-1 2 0l3 3q1 1 0 2L9 20l-6 1zM14 5l5 5M4 15l5 5',
    tree: 'M3 9h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3V6h3m-3 6v6h3',
    list: 'M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13',
    file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 14h6m-3-3v6',
    code: 'M8 6l-6 6 6 6m8-12 6 6-6 6m-2-15-4 18',
    type: 'M3 4h18v16H3zM3 9h18M7 13h2m3 0h5M7 16h2m3 0h5',
    back: 'M20 12H4m7-7-7 7 7 7',
    trash: 'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
    help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 5 2.25Q12 12.5 12 14M12 17h.01',
    sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5M20 20l-1.5-1.5M4 20l1.5-1.5M20 4l-1.5 1.5',
    moon: 'M21 14A9.5 9.5 0 0 1 10 3 9.2 9.2 0 1 0 21 14z',
    search: 'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0m-2 5 6 6',
    monitor: 'M5 4h14q2 0 2 2v10H3V6q0-2 2-2zM12 16v4m-5 0h10',
    close: 'M5 5l14 14M19 5 5 19',
  };

  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'glyph glyph-' + name);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', lines[name]);
    svg.append(path);
    return svg;
  }

  function hydrate(root) {
    root.querySelectorAll('i[data-icon]').forEach(i => i.replaceWith(icon(i.dataset.icon)));
  }

  hydrate(document);
  hydrate(document.querySelector('#welcome').content);
  window.siteIcon = icon;
})();
