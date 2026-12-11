// The graph of a workflow: steps (nodes), each with the steps it takes its input from. A step waits for all of its
// inputs; steps with nothing left to wait for run side by side. Ported from shared.ts of Visual Workflows
// (github.com/dmitriikapustin/bb-plugins-by-kapustin, MIT, Dmitrii Kapustin).
//
// A classic script for the view (window.WFGraph) and a CommonJS module for the tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WFGraph = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_NODES = 40;
  var MAX_INPUTS = 16;
  var NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  var SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

  function name(n) {
    return n.label || n.id;
  }

  /** Checks ids, links and cycles; returns the nodes in an order where every node comes after its inputs. */
  function validateGraph(nodes) {
    var byId = new Map();
    nodes.forEach(function (n) {
      if (byId.has(n.id)) throw new Error('Шаг «' + n.id + '» встречается дважды');
      byId.set(n.id, n);
    });
    nodes.forEach(function (n) {
      n.inputs.forEach(function (i) {
        if (i === n.id) throw new Error('Шаг «' + name(n) + '» не может зависеть от себя');
        if (!byId.has(i)) throw new Error('У шага «' + name(n) + '» неизвестный вход «' + i + '»');
      });
    });
    var order = [];
    var state = new Map(); // 1: on the path being walked, 2: done
    function visit(n, trail) {
      var st = state.get(n.id);
      if (st === 2) return;
      if (st === 1) {
        throw new Error('Цикл: ' + trail.concat(n).map(name).join(' → '));
      }
      state.set(n.id, 1);
      n.inputs.forEach(function (i) {
        visit(byId.get(i), trail.concat(n));
      });
      state.set(n.id, 2);
      order.push(n);
    }
    nodes.forEach(function (n) {
      visit(n, []);
    });
    return order;
  }

  /** The longest path to each node: the column it stands in. */
  function graphLayers(nodes) {
    var depth = new Map();
    validateGraph(nodes).forEach(function (n) {
      depth.set(
        n.id,
        n.inputs.reduce(function (d, i) {
          return Math.max(d, (depth.get(i) || 0) + 1);
        }, 0),
      );
    });
    return depth;
  }

  /**
   * Draws a link from next.source into next.target, taking `previous` away in the same change (moving one end of a
   * link). Answers the new nodes; on any problem it throws and the nodes given stay as they were.
   */
  function connectGraph(nodes, next, previous) {
    var has = function (id) {
      return nodes.some(function (n) {
        return n.id === id;
      });
    };
    if (!has(next.source) || !has(next.target)) throw new Error('Шага на конце связи уже нет');
    if (
      previous &&
      !nodes.some(function (n) {
        return n.id === previous.target && n.inputs.indexOf(previous.source) >= 0;
      })
    ) {
      throw new Error('Этой связи уже нет');
    }
    var result = nodes.map(function (n) {
      var inputs = n.inputs;
      if (previous && previous.target === n.id) {
        inputs = inputs.filter(function (id) {
          return id !== previous.source;
        });
      }
      if (n.id === next.target && inputs.indexOf(next.source) < 0) inputs = inputs.concat(next.source);
      if (inputs.length > MAX_INPUTS) throw new Error('У шага может быть не больше ' + MAX_INPUTS + ' входов');
      return inputs === n.inputs ? n : Object.assign({}, n, { inputs: inputs });
    });
    validateGraph(result);
    return result;
  }

  /** The steps whose results make the run's result: those marked final, or else every step nothing takes input from. */
  function outputNodes(nodes) {
    var finals = nodes.filter(function (n) {
      return n.final;
    });
    if (finals.length) return finals;
    return nodes.filter(function (n) {
      return !nodes.some(function (m) {
        return m.inputs.indexOf(n.id) >= 0;
      });
    });
  }

  /** The nodes by column, for a one-line preview: [[plan], [build, tests], [review]]. */
  function columns(nodes) {
    var depth;
    try {
      depth = graphLayers(nodes);
    } catch (e) {
      return [nodes.slice()];
    }
    var cols = [];
    nodes.forEach(function (n) {
      var d = depth.get(n.id) || 0;
      (cols[d] = cols[d] || []).push(n);
    });
    return cols.filter(Boolean);
  }

  /**
   * Where each node stands when it has no position of its own: columns by depth, rows in the order of the nodes.
   * A graph with a cycle puts everything in one column.
   */
  function autoPositions(nodes, size) {
    var depth = new Map();
    try {
      depth = graphLayers(nodes);
    } catch (e) {
      depth = new Map();
    }
    var rows = new Map();
    var out = new Map();
    nodes.forEach(function (n) {
      var col = depth.get(n.id) || 0;
      var row = rows.get(col) || 0;
      rows.set(col, row + 1);
      out.set(n.id, n.position ? { x: n.position.x, y: n.position.y } : { x: size.pad + col * size.colStep, y: size.pad + row * size.rowStep });
    });
    return out;
  }

  // Slugs and node ids are Latin (they go into tools and placeholders), so Cyrillic is transliterated: «Аналитик» → analitik.
  var CYRILLIC = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
    н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
    ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', є: 'e', і: 'i', ї: 'i', ґ: 'g',
  };

  function slugify(text) {
    return String(text)
      .toLowerCase()
      .replace(/[а-яёєіїґ]/g, function (ch) {
        return CYRILLIC[ch] !== undefined ? CYRILLIC[ch] : '';
      })
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/g, '');
  }

  /** A node id from a label that no node has yet: «Ревью» → review… → revyu, revyu_2, … */
  function uniqueId(base, taken) {
    var root = (slugify(base).replace(/-/g, '_') || 'step').slice(0, 24).replace(/_+$/g, '') || 'step';
    if (!/^[a-z0-9]/.test(root)) root = 's' + root;
    if (!taken.has(root)) return root;
    for (var i = 2; ; i++) {
      if (!taken.has(root + '_' + i)) return root + '_' + i;
    }
  }

  return {
    MAX_NODES: MAX_NODES,
    MAX_INPUTS: MAX_INPUTS,
    NODE_ID_RE: NODE_ID_RE,
    SLUG_RE: SLUG_RE,
    validateGraph: validateGraph,
    graphLayers: graphLayers,
    connectGraph: connectGraph,
    outputNodes: outputNodes,
    columns: columns,
    autoPositions: autoPositions,
    slugify: slugify,
    uniqueId: uniqueId,
  };
});
