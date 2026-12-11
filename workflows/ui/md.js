// A small Markdown renderer for the results of steps: it builds DOM nodes and never parses HTML, so whatever an agent
// wrote is shown as text. Headings, paragraphs, lists, quotes, code blocks, tables, rules, and inline code, bold,
// italic and links (shown as text with the address beside it: a sandboxed view does not navigate).
(function (root) {
  'use strict';

  function el(tag, cls) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  }

  var INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+)/g;

  function inline(parent, text) {
    // A regex of its own per call: bold and italic recurse, and a shared /g regex would start over from their end.
    var re = new RegExp(INLINE.source, 'g');
    var last = 0;
    var m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      if (m[1]) {
        var c = el('code', 'wf-md__code');
        c.textContent = m[2];
        parent.append(c);
      } else if (m[3] || m[4]) {
        var b = el('strong');
        inline(b, m[3] || m[4]);
        parent.append(b);
      } else if (m[5] || m[6]) {
        var i = el('em');
        inline(i, m[5] || m[6]);
        parent.append(i);
      } else if (m[7]) {
        var a = el('span', 'wf-md__link');
        inline(a, m[7]);
        var href = el('span', 'wf-md__href');
        href.textContent = ' (' + m[8] + ')';
        parent.append(a, href);
      } else {
        var u = el('span', 'wf-md__link');
        u.textContent = m[9];
        parent.append(u);
      }
      last = re.lastIndex;
    }
    if (last < text.length) parent.append(text.slice(last));
  }

  var LI = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

  function indentOf(line) {
    return /^\s*/.exec(line)[0].length;
  }

  function isTableRow(line) {
    return /^\s*\|.*\|\s*$/.test(line);
  }
  function cells(line) {
    return line.trim().replace(/^\||\|$/g, '').split('|').map(function (s) {
      return s.trim();
    });
  }

  /** Renders Markdown into a new element (class wf-md). */
  function render(text) {
    var out = el('div', 'wf-md');
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    var i = 0;
    var para = [];

    function flush() {
      if (!para.length) return;
      var p = el('p');
      para.forEach(function (line, k) {
        if (k) p.append(el('br'));
        inline(p, line);
      });
      out.append(p);
      para = [];
    }

    while (i < lines.length) {
      var line = lines[i];
      var fence = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/.exec(line);
      if (fence) {
        flush();
        var body = [];
        i++;
        while (i < lines.length && lines[i].trim().indexOf(fence[1]) !== 0) body.push(lines[i++]);
        i++;
        var pre = el('pre', 'wf-md__pre');
        var code = el('code');
        code.textContent = body.join('\n');
        pre.append(code);
        out.append(pre);
        continue;
      }
      if (!line.trim()) {
        flush();
        i++;
        continue;
      }
      var h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (h) {
        flush();
        var hn = el('h' + Math.min(6, h[1].length + 2), 'wf-md__h');
        inline(hn, h[2]);
        out.append(hn);
        i++;
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flush();
        out.append(el('hr'));
        i++;
        continue;
      }
      if (/^\s*>/.test(line)) {
        flush();
        var quote = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
        var bq = render(quote.join('\n'));
        bq.className = 'wf-md__quote';
        out.append(bq);
        continue;
      }
      if (isTableRow(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].indexOf('-') >= 0) {
        flush();
        var table = el('table', 'wf-md__table');
        var head = el('tr');
        cells(line).forEach(function (c) {
          var th = el('th');
          inline(th, c);
          head.append(th);
        });
        var thead = el('thead');
        thead.append(head);
        table.append(thead);
        var tbody = el('tbody');
        i += 2;
        while (i < lines.length && isTableRow(lines[i])) {
          var tr = el('tr');
          cells(lines[i++]).forEach(function (c) {
            var td = el('td');
            inline(td, c);
            tr.append(td);
          });
          tbody.append(tr);
        }
        table.append(tbody);
        var wrap = el('div', 'wf-md__scroll');
        wrap.append(table);
        out.append(wrap);
        continue;
      }
      var li = LI.exec(line);
      if (li) {
        flush();
        var base = li[1].length;
        var list = el(/\d/.test(li[2]) ? 'ol' : 'ul', 'wf-md__list');
        var item = null;
        var sub = [];
        var closeSub = function () {
          if (item && sub.length) item.append(render(sub.join('\n')));
          sub = [];
        };
        while (i < lines.length) {
          var cur = lines[i];
          var m = LI.exec(cur);
          var ind = indentOf(cur);
          if (m && ind <= base + 1) {
            closeSub();
            item = el('li');
            var task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
            if (task) {
              var box = el('span', 'wf-md__check');
              box.textContent = task[1] === ' ' ? '\u2610 ' : '\u2611 ';
              item.append(box);
              inline(item, task[2]);
            } else inline(item, m[3]);
            list.append(item);
            i++;
          } else if (cur.trim() && ind > base) {
            sub.push(cur.slice(Math.min(ind, base + 2)));
            i++;
          } else if (!cur.trim() && i + 1 < lines.length && lines[i + 1].trim()) {
            var next = lines[i + 1];
            var nm = LI.exec(next);
            if ((nm && indentOf(next) <= base + 1) || indentOf(next) > base) {
              if (sub.length) sub.push('');
              i++;
            } else break;
          } else break;
        }
        closeSub();
        out.append(list);
        continue;
      }
      para.push(line);
      i++;
    }
    flush();
    return out;
  }

  root.WFMarkdown = { render: render };
})(typeof self !== 'undefined' ? self : this);
