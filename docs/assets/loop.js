// Text templating for the loop screens. The build uses it in Node and each page uses it in the browser,
// so a screen is drawn the same way before and after a press.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LoopCore = factory();
})(this, function () {
  var HOLE = /\{\{\s*([^}]+?)\s*\}\}/g;
  var WHOLE = /^\{\{\s*([^}]+?)\s*\}\}$/;
  var TAG = /<([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  var ATTR = /([^\s=\/]+)(?:="([^"]*)")?/g;
  var BLOCK = /<sc-(for|if)\b((?:"[^"]*"|[^>"])*)>([\s\S]*?)<\/sc-\1>/g;

  function getPath(obj, p) {
    var cur = obj;
    var keys = p.split('.');
    for (var i = 0; i < keys.length; i++) {
      if (cur == null) return undefined;
      cur = cur[keys[i]];
    }
    return cur;
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function escAttr(v) {
    return esc(v).replace(/"/g, '&quot;');
  }

  function lookup(scope, p) {
    if (p === 'true') return true;
    if (p === 'false') return false;
    var head = p.split('.')[0];
    if (scope.local && Object.prototype.hasOwnProperty.call(scope.local, head)) return getPath(scope.local, p);
    return getPath(scope.vals, p);
  }

  function fillText(s, scope) {
    if (s.indexOf('{{') < 0) return s;
    return s.replace(HOLE, function (m, p) { return esc(lookup(scope, p)); });
  }

  function fillTag(name, attrs, scope, handlers) {
    if (attrs.indexOf('{{') < 0) return '<' + name + attrs + '>';
    var after = '';
    var out = attrs.replace(ATTR, function (m, an, av) {
      if (av === undefined || av.indexOf('{{') < 0) return m;
      var whole = WHOLE.exec(av);
      if (/^on[A-Z]/.test(an)) {
        var fn = whole ? lookup(scope, whole[1]) : null;
        if (typeof fn !== 'function') return '';
        handlers.push(fn);
        return 'data-dc-' + an.slice(2).toLowerCase() + '="' + (handlers.length - 1) + '"';
      }
      if (an === 'checked' || an === 'disabled') return whole && lookup(scope, whole[1]) ? an : '';
      if (an.indexOf('hint-placeholder') === 0) return '';
      var val = av.replace(HOLE, function (mm, p) { return escAttr(lookup(scope, p)); });
      if (an === 'value' && name.toLowerCase() === 'textarea') { after = val; return ''; }
      return an + '="' + val + '"';
    });
    return '<' + name + out + '>' + after;
  }

  function fill(s, scope, handlers) {
    var out = '';
    var last = 0;
    var re = new RegExp(TAG.source, 'g');
    var m;
    while ((m = re.exec(s))) {
      out += fillText(s.slice(last, m.index), scope) + fillTag(m[1], m[2], scope, handlers);
      last = re.lastIndex;
    }
    return out + fillText(s.slice(last), scope);
  }

  // tpl: the screen's markup with its repeat and show-when blocks; vals: what the screen's logic returns;
  // handlers: filled with the press functions, in the order their controls appear.
  function render(tpl, vals, handlers) {
    var out = '';
    var last = 0;
    var re = new RegExp(BLOCK.source, 'g');
    var scope = { vals: vals, local: null };
    var m;
    while ((m = re.exec(tpl))) {
      out += fill(tpl.slice(last, m.index), scope, handlers);
      if (m[1] === 'for') {
        var list = /list="\{\{\s*([^}]+?)\s*\}\}"/.exec(m[2]);
        var as = /as="([^"]+)"/.exec(m[2]);
        var arr = list ? lookup(scope, list[1]) : null;
        if (Array.isArray(arr)) {
          for (var i = 0; i < arr.length; i++) {
            var local = { $index: i };
            local[as ? as[1] : 'item'] = arr[i];
            out += fill(m[3], { vals: vals, local: local }, handlers);
          }
        }
      } else {
        var v = /value="\{\{\s*([^}]+?)\s*\}\}"/.exec(m[2]);
        if (v && lookup(scope, v[1])) out += fill(m[3], scope, handlers);
      }
      last = re.lastIndex;
    }
    return out + fill(tpl.slice(last), scope, handlers);
  }

  return { render: render, getPath: getPath, esc: esc };
});

// Runs one loop screen in a plain browser page: draws it from its markup and redraws it after each press.
(function () {
  var core = window.LoopCore;
  var comp = null;
  var root = null;
  var tpl = '';
  var handlers = [];
  var queued = false;

  class DCLogic {
    constructor() { this.props = {}; }
    setState(s) {
      var next = typeof s === 'function' ? s(this.state || {}) : s;
      this.state = Object.assign({}, this.state, next);
      schedule();
    }
  }

  function schedule() {
    if (queued) return;
    queued = true;
    Promise.resolve().then(function () { queued = false; draw(); });
  }

  function sameKind(a, b) {
    return a.nodeType === 1 && b.nodeType === 1 && a.tagName === b.tagName && a.namespaceURI === b.namespaceURI;
  }

  // Changes the page in place to match the new drawing, so a field keeps its cursor while you type.
  function morph(from, to) {
    var i;
    var fa = Array.prototype.slice.call(from.attributes);
    for (i = 0; i < fa.length; i++) if (!to.hasAttribute(fa[i].name)) from.removeAttribute(fa[i].name);
    var ta = Array.prototype.slice.call(to.attributes);
    for (i = 0; i < ta.length; i++) if (from.getAttribute(ta[i].name) !== ta[i].value) from.setAttribute(ta[i].name, ta[i].value);
    if (from.tagName === 'INPUT') {
      if (from.type === 'checkbox' || from.type === 'radio') {
        var on = to.hasAttribute('checked');
        if (from.checked !== on) from.checked = on;
      } else {
        var v = to.getAttribute('value') || '';
        if (from.value !== v) from.value = v;
      }
      return;
    }
    if (from.tagName === 'TEXTAREA') {
      if (from.defaultValue !== to.defaultValue) from.defaultValue = to.defaultValue;
      if (from.value !== to.value) from.value = to.value;
      return;
    }
    morphChildren(from, to);
  }

  function morphChildren(from, to) {
    var a = Array.prototype.slice.call(from.childNodes);
    var b = Array.prototype.slice.call(to.childNodes);
    var n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i++) {
      var x = a[i];
      var y = b[i];
      if (!y) { from.removeChild(x); continue; }
      if (!x) { from.appendChild(y); continue; }
      if (sameKind(x, y)) morph(x, y);
      else if (x.nodeType === 3 && y.nodeType === 3) { if (x.data !== y.data) x.data = y.data; }
      else from.replaceChild(y, x);
    }
  }

  function draw() {
    handlers = [];
    var html = core.render(tpl, comp.renderVals() || {}, handlers);
    var t = document.createElement('template');
    t.innerHTML = html;
    morphChildren(root, t.content);
  }

  function call(index, e, el) {
    var fn = handlers[Number(index)];
    if (typeof fn === 'function') {
      fn({
        target: e.target,
        currentTarget: el,
        nativeEvent: e,
        preventDefault: function () { e.preventDefault(); },
        stopPropagation: function () { e.stopPropagation(); }
      });
    }
    schedule();
  }

  function isToggle(el) {
    return el.tagName === 'SELECT' || (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio'));
  }

  function start(Component) {
    root = document.getElementById('dc-root');
    tpl = document.getElementById('dc-template').textContent;
    comp = new Component();
    root.addEventListener('click', function (e) {
      var el = e.target.closest ? e.target.closest('[data-dc-click]') : null;
      if (el && root.contains(el)) call(el.getAttribute('data-dc-click'), e, el);
    });
    root.addEventListener('input', function (e) {
      var el = e.target;
      if (el.hasAttribute && el.hasAttribute('data-dc-change') && !isToggle(el)) call(el.getAttribute('data-dc-change'), e, el);
    });
    root.addEventListener('change', function (e) {
      var el = e.target;
      if (el.hasAttribute && el.hasAttribute('data-dc-change') && isToggle(el)) call(el.getAttribute('data-dc-change'), e, el);
    });
    draw();
  }

  window.DCLogic = DCLogic;
  // html() gives the screen's markup for its present state, drawn from nothing; the page test compares with it
  window.LoopRuntime = { start: start, html: function () { return core.render(tpl, comp.renderVals() || {}, []); } };
})();
