/*
 * app.js - all the behaviour.
 *
 * Reading order, top to bottom:
 *   1. Small helpers (DOM building, hashing, dates)
 *   2. Storage - localStorage with an in-memory fallback
 *   3. State - seeding from data.js, loading, saving
 *   4. Sharing - turning your changes into a short link, and merging one back in
 *   5. Rendering - building the DOM
 *   6. Events - everything the user can do
 *   7. Boot
 *
 * Two deliberate choices worth knowing about:
 *
 * - The DOM is built with createElement, never by gluing HTML strings together.
 *   That removes a whole class of bugs: text typed by you or Ati can never be
 *   read as markup, so there is nothing to "escape".
 *
 * - Destructive actions never use window.confirm(). Embedded browsers (the
 *   preview pane, in-app browsers inside WhatsApp or Instagram) silently
 *   swallow it and it just returns false, which makes the button look broken.
 *   Instead each dangerous button arms itself on the first click and acts on
 *   the second.
 */
(function () {
  'use strict';

  var DATA = window.BM_DATA;
  var STORAGE_KEY = 'bm-packing-v1';
  var SHARE_VERSION = 1;
  var MAX_URL = 8000; // beyond this, messaging apps start mangling links

  var PEOPLE_BY_ID = {};
  DATA.people.forEach(function (p) { PEOPLE_BY_ID[p.id] = p; });

  /* ==========================================================
     1. HELPERS
     ========================================================== */

  /**
   * Build a DOM element.
   * props: 'class' and 'text' are special-cased, anything else becomes an
   * attribute. children can be a node, an array of nodes, or omitted.
   */
  function h(tag, props, children) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else node.setAttribute(key, value === true ? '' : String(value));
      });
    }
    if (children) {
      (Array.isArray(children) ? children : [children]).forEach(function (child) {
        if (child) node.appendChild(child);
      });
    }
    return node;
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';

  // Each icon is a list of [tagName, attributes]. Stroke styling lives on the
  // <svg> so individual shapes stay short.
  var ICONS = {
    chevron:  [['path', { d: 'M6 9.5l6 6 6-6' }]],
    pencil:   [['path', { d: 'M4 20h4L20 8l-4-4L4 16v4z' }]],
    trash:    [['path', { d: 'M4 7h16M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7' }]],
    share:    [['path', { d: 'M12 15.5V3.5M8 7.5l4-4 4 4' }], ['path', { d: 'M5 13.5v6h14v-6' }]],
    sun:      [['circle', { cx: 12, cy: 12, r: 4 }], ['path', { d: 'M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.2 5.2l1.4 1.4M17.4 17.4l1.4 1.4M18.8 5.2l-1.4 1.4M6.6 17.4l-1.4 1.4' }]],
    moon:     [['path', { d: 'M20.5 14.5A8.5 8.5 0 019.5 3.5a8.5 8.5 0 1011 11z' }]],
    check:    [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
    copy:     [['path', { d: 'M9 9h11v11H9z' }], ['path', { d: 'M15 5.5H4.5v11' }]]
  };

  function icon(name) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    (ICONS[name] || []).forEach(function (shape) {
      var el = document.createElementNS(SVG_NS, shape[0]);
      Object.keys(shape[1]).forEach(function (attr) { el.setAttribute(attr, shape[1][attr]); });
      svg.appendChild(el);
    });
    return svg;
  }

  /**
   * FNV-1a, a small, fast, non-cryptographic hash. Used to give every default
   * item a stable id derived from its text, so that reordering the list in
   * data.js later does not shuffle everyone's saved tick marks.
   */
  function hash(str) {
    var value = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      value ^= str.charCodeAt(i);
      value = (value + ((value << 1) + (value << 4) + (value << 7) + (value << 8) + (value << 24))) >>> 0;
    }
    return value.toString(36);
  }

  function customId() {
    return 'x' + Date.now().toString(36) + Math.floor(Math.random() * 1679616).toString(36);
  }

  /** Whole days from today until an ISO date, comparing local midnights. */
  function daysUntil(iso) {
    var parts = String(iso).split('-');
    var target = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target - today) / 86400000);
  }

  function shortDate(iso) {
    var parts = String(iso).split('-');
    return Number(parts[2]) + '.' + Number(parts[1]);
  }

  function relativeDays(days) {
    if (days < 0) return 'עבר';
    if (days === 0) return 'היום';
    if (days === 1) return 'מחר';
    if (days === 2) return 'מחרתיים';
    return 'בעוד ' + days + ' ימים';
  }

  /**
   * Hebrew counts one thing differently from many, so "1 פריטים חדשים" reads
   * as broken. Pass the singular phrase and the plural noun separately.
   */
  function countPhrase(n, singular, plural) {
    return n === 1 ? singular : n + ' ' + plural;
  }

  /* ==========================================================
     2. STORAGE
     ========================================================== */

  // localStorage throws in private mode and in some embedded webviews, so every
  // call is guarded and falls back to a plain object that lives for this tab only.
  var store = (function () {
    var usable = false;
    try {
      window.localStorage.setItem('__bm__', '1');
      window.localStorage.removeItem('__bm__');
      usable = true;
    } catch (err) { usable = false; }
    var memory = {};
    return {
      usable: usable,
      get: function (key) {
        try { return usable ? window.localStorage.getItem(key) : (memory[key] || null); }
        catch (err) { return null; }
      },
      set: function (key, value) {
        try { if (usable) window.localStorage.setItem(key, value); else memory[key] = value; }
        catch (err) { /* quota full - progress stays in memory for this session */ }
      }
    };
  })();

  /* ==========================================================
     3. STATE
     ========================================================== */

  var state = null;
  var itemIndex = {};   // id -> { item, person, section }
  var editing = null;   // { person, section, id } - id null means "new item"
  var query = '';
  var filter = 'all';   // 'all' | 'left'
  var leaveTimers = {};

  /** Build one section's items fresh from data.js. */
  function seedSection(personId, sectionId) {
    var section = DATA.sections[sectionId];
    var items = [];
    var used = {};
    section.groups.forEach(function (group) {
      group.items.forEach(function (raw) {
        var id = personId + '.' + sectionId + '.' + hash(raw.t);
        // Two different items hashing the same is vanishingly unlikely, but a
        // silent id clash would be very confusing, so we make it impossible.
        while (used[id]) id += '_';
        used[id] = true;
        items.push({
          id: id,
          t: raw.t,
          n: raw.n || '',
          g: group.title || '',
          due: raw.due || '',
          d: false
        });
      });
    });
    return items;
  }

  function seedBoard(personId) {
    var board = {};
    DATA.boards[personId].forEach(function (sectionId) {
      board[sectionId] = seedSection(personId, sectionId);
    });
    return board;
  }

  function freshState() {
    var lists = {};
    DATA.people.forEach(function (person) { lists[person.id] = seedBoard(person.id); });
    return { v: 1, me: null, tab: DATA.people[0].id, theme: null, collapsed: {}, lists: lists };
  }

  /**
   * Guard against a saved blob that is valid JSON but the wrong shape - for
   * example one written by an older version. Anything missing is re-seeded
   * rather than throwing on first render.
   */
  function normalise(loaded) {
    if (!loaded || typeof loaded !== 'object' || !loaded.lists) return null;
    var base = freshState();
    base.me = (loaded.me === 'L' || loaded.me === 'A') ? loaded.me : null;
    base.tab = PEOPLE_BY_ID[loaded.tab] ? loaded.tab : DATA.people[0].id;
    base.theme = (loaded.theme === 'light' || loaded.theme === 'dark') ? loaded.theme : null;
    base.collapsed = (loaded.collapsed && typeof loaded.collapsed === 'object') ? loaded.collapsed : {};
    DATA.people.forEach(function (person) {
      DATA.boards[person.id].forEach(function (sectionId) {
        var saved = loaded.lists[person.id] && loaded.lists[person.id][sectionId];
        if (!Array.isArray(saved)) return;
        base.lists[person.id][sectionId] = saved
          .filter(function (item) { return item && typeof item.id === 'string' && typeof item.t === 'string'; })
          .map(function (item) {
            return {
              id: item.id,
              t: item.t,
              n: typeof item.n === 'string' ? item.n : '',
              g: typeof item.g === 'string' ? item.g : '',
              due: typeof item.due === 'string' ? item.due : '',
              d: item.d === true
            };
          });
      });
    });
    return base;
  }

  function rebuildIndex() {
    itemIndex = {};
    eachItem(function (item, personId, sectionId) {
      itemIndex[item.id] = { item: item, person: personId, section: sectionId };
    });
  }

  function eachItem(fn) {
    DATA.people.forEach(function (person) {
      DATA.boards[person.id].forEach(function (sectionId) {
        (state.lists[person.id][sectionId] || []).forEach(function (item) {
          fn(item, person.id, sectionId);
        });
      });
    });
  }

  var saveTimer = null;
  var flashTimer = null;

  /** Debounced so that ticking ten boxes quickly writes once, not ten times. */
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      store.set(STORAGE_KEY, JSON.stringify(state));
      if (!store.usable) return;
      var note = document.getElementById('saveNote');
      note.textContent = 'נשמר ✓';
      note.classList.add('is-flash');
      clearTimeout(flashTimer);
      flashTimer = setTimeout(function () {
        note.textContent = 'נשמר אוטומטית במכשיר הזה';
        note.classList.remove('is-flash');
      }, 1400);
    }, 350);
  }

  /* ==========================================================
     4. SHARING
     ========================================================== */

  /*
   * A share link does NOT contain the whole list. Both copies of the app already
   * have the same built-in list from data.js, so the link only needs to carry
   * the difference: items you added, items you reworded, items you deleted, and
   * optionally which boxes you have ticked.
   *
   * That is the difference between a ~32KB link that WhatsApp refuses to send
   * and a ~200 byte one that just works.
   */

  function buildDelta(includeChecks) {
    var delta = { v: SHARE_VERSION, by: state.me || '', add: [], mod: [], del: [] };

    DATA.people.forEach(function (person) {
      DATA.boards[person.id].forEach(function (sectionId) {
        var defaults = seedSection(person.id, sectionId);
        var defaultsById = {};
        defaults.forEach(function (item) { defaultsById[item.id] = item; });

        var present = {};
        (state.lists[person.id][sectionId] || []).forEach(function (item) {
          present[item.id] = true;
          var original = defaultsById[item.id];
          if (!original) {
            delta.add.push({ p: person.id, k: sectionId, id: item.id, t: item.t, n: item.n, g: item.g });
          } else if (original.t !== item.t || original.n !== item.n) {
            delta.mod.push({ id: item.id, t: item.t, n: item.n });
          }
        });

        defaults.forEach(function (original) {
          if (!present[original.id]) delta.del.push(original.id);
        });
      });
    });

    if (includeChecks) {
      delta.chk = [];
      eachItem(function (item) { if (item.d) delta.chk.push(item.id); });
    }
    return delta;
  }

  // btoa only handles bytes, so Hebrew has to go through TextEncoder first.
  // The result is then made URL-safe: + and / are meaningful in a URL.
  function encodePayload(obj) {
    var bytes = new TextEncoder().encode(JSON.stringify(obj));
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodePayload(text) {
    var base64 = text.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function shareUrl(includeChecks) {
    var base = location.origin + location.pathname;
    return base + '#s=' + encodePayload(buildDelta(includeChecks));
  }

  /** Count what a delta would actually change, so we can describe it honestly. */
  function previewDelta(delta) {
    var summary = { add: 0, mod: 0, del: 0, checks: 0 };
    (delta.add || []).forEach(function (entry) {
      var found = itemIndex[entry.id];
      if (!found) summary.add++;
      // Already have it, but they reworded it since - counts as an update.
      else if (found.item.t !== entry.t || found.item.n !== (entry.n || '')) summary.mod++;
    });
    (delta.mod || []).forEach(function (entry) {
      var found = itemIndex[entry.id];
      if (found && (found.item.t !== entry.t || found.item.n !== (entry.n || ''))) summary.mod++;
    });
    (delta.del || []).forEach(function (id) {
      if (itemIndex[id]) summary.del++;
    });
    if (Array.isArray(delta.chk)) {
      var incoming = {};
      delta.chk.forEach(function (id) { incoming[id] = true; });
      eachItem(function (item) {
        if (item.d !== !!incoming[item.id]) summary.checks++;
      });
    }
    return summary;
  }

  function applyDelta(delta, takeChecks) {
    (delta.mod || []).forEach(function (entry) {
      var found = itemIndex[entry.id];
      if (found) {
        found.item.t = entry.t;
        found.item.n = entry.n || '';
      }
    });

    (delta.del || []).forEach(function (id) {
      var found = itemIndex[id];
      if (!found) return;
      var list = state.lists[found.person][found.section];
      var at = list.indexOf(found.item);
      if (at > -1) list.splice(at, 1);
    });

    rebuildIndex();

    // Upsert rather than insert-if-missing. If you already received one of
    // their custom items and they have since reworded it, a plain "skip if the
    // id exists" would silently drop the new wording.
    (delta.add || []).forEach(function (entry) {
      var found = itemIndex[entry.id];
      if (found) {
        found.item.t = entry.t;
        found.item.n = entry.n || '';
        return;
      }
      var list = state.lists[entry.p] && state.lists[entry.p][entry.k];
      if (!list) return;
      list.push({ id: entry.id, t: entry.t, n: entry.n || '', g: entry.g || '', due: '', d: false });
    });

    rebuildIndex();

    if (takeChecks && Array.isArray(delta.chk)) {
      var incoming = {};
      delta.chk.forEach(function (id) { incoming[id] = true; });
      eachItem(function (item) { item.d = !!incoming[item.id]; });
    }
  }

  /* ==========================================================
     5. RENDERING
     ========================================================== */

  /** Split text around the search term, returning nodes with <mark> around hits. */
  function highlight(text) {
    if (!query) return [document.createTextNode(text)];
    var out = [];
    var haystack = text.toLowerCase();
    var needle = query.toLowerCase();
    var from = 0;
    for (;;) {
      var at = haystack.indexOf(needle, from);
      if (at === -1) {
        out.push(document.createTextNode(text.slice(from)));
        break;
      }
      if (at > from) out.push(document.createTextNode(text.slice(from, at)));
      out.push(h('mark', { text: text.slice(at, at + needle.length) }));
      from = at + needle.length;
    }
    return out;
  }

  function matches(item) {
    if (filter === 'left' && item.d) return false;
    if (!query) return true;
    var needle = query.toLowerCase();
    return item.t.toLowerCase().indexOf(needle) > -1 || item.n.toLowerCase().indexOf(needle) > -1;
  }

  function dueChip(iso) {
    var days = daysUntil(iso);
    var className = 'due';
    if (days < 0) className += ' is-past';
    else if (days <= 2) className += ' is-now';
    else if (days <= 7) className += ' is-soon';
    return h('span', { class: className, text: shortDate(iso) + ' · ' + relativeDays(days) });
  }

  function rowButton(name, label, extraClass, data) {
    var button = h('button', {
      type: 'button',
      class: 'rowbtn' + (extraClass ? ' ' + extraClass : ''),
      'aria-label': label,
      title: label,
      'data-icon': name
    });
    Object.keys(data || {}).forEach(function (key) { button.setAttribute('data-' + key, data[key]); });
    button.appendChild(icon(name));
    return button;
  }

  function renderItem(item) {
    var li = h('li', { class: 'item' + (item.d ? ' is-done' : ''), 'data-id': item.id });

    var label = h('label', { class: 'item__label' });
    var input = h('input', { type: 'checkbox', class: 'item__input', 'data-id': item.id });
    input.checked = item.d;
    label.appendChild(input);
    label.appendChild(h('span', { class: 'item__box' }));

    var text = h('span', { class: 'item__text' });
    text.appendChild(h('span', { class: 'item__title' }, highlight(item.t)));
    if (item.n) text.appendChild(h('span', { class: 'item__note' }, highlight(item.n)));
    if (item.due) text.appendChild(h('span', { class: 'item__due' }, dueChip(item.due)));
    label.appendChild(text);
    li.appendChild(label);

    var controls = h('span', { class: 'item__controls' }, [
      rowButton('pencil', 'עריכת הפריט', null, { act: 'edit', id: item.id }),
      rowButton('trash', 'מחיקת הפריט', 'rowbtn--danger', { act: 'delete', id: item.id, confirm: 'למחוק?' })
    ]);
    li.appendChild(controls);
    return li;
  }

  function renderEditor(item) {
    var titleInput = h('input', {
      class: 'editor__input editor__field-title',
      placeholder: 'שם הפריט',
      'aria-label': 'שם הפריט'
    });
    titleInput.value = item ? item.t : '';

    var noteInput = h('input', {
      class: 'editor__input editor__input--note editor__field-note',
      placeholder: 'הערה קטנה (לא חובה)',
      'aria-label': 'הערה'
    });
    noteInput.value = item ? item.n : '';

    return h('li', { class: 'editor' }, h('div', { class: 'editor__inner' }, [
      titleInput,
      noteInput,
      h('div', { class: 'editor__actions' }, [
        h('button', { type: 'button', class: 'btn btn--primary', 'data-act': 'editor-save', text: 'שמירה' }),
        h('button', { type: 'button', class: 'btn btn--ghost', 'data-act': 'editor-cancel', text: 'ביטול' })
      ])
    ]));
  }

  function renderSection(personId, sectionId) {
    var meta = DATA.sections[sectionId];
    var items = state.lists[personId][sectionId] || [];
    var done = items.filter(function (item) { return item.d; }).length;
    var complete = items.length > 0 && done === items.length;
    var key = personId + '.' + sectionId;
    var collapsed = state.collapsed[key] === true;

    var section = h('section', {
      class: 'section' + (complete ? ' is-complete' : '') + (collapsed ? ' is-collapsed' : ''),
      'data-person': personId,
      'data-section': sectionId
    });

    var heading = h('div', { class: 'section__heading' }, [
      h('h2', { class: 'section__title' }, [
        document.createTextNode(meta.title),
        h('small', { class: 'section__sub', text: meta.sub })
      ])
    ]);

    var metaBox = h('span', { class: 'section__meta' });
    if (meta.due) metaBox.appendChild(dueChip(meta.due));
    metaBox.appendChild(h('span', { class: 'section__count', text: done + ' / ' + items.length }));
    var chevron = icon('chevron');
    chevron.setAttribute('class', 'section__chevron');
    metaBox.appendChild(chevron);

    var header = h('button', {
      type: 'button',
      class: 'section__header',
      'data-act': 'toggle-section',
      'aria-expanded': collapsed ? 'false' : 'true'
    }, [
      h('span', { class: 'section__icon', 'aria-hidden': 'true', text: meta.icon }),
      heading,
      metaBox
    ]);
    section.appendChild(header);

    section.appendChild(h('div', { class: 'section__bar' },
      h('span', {
        class: 'section__bar-fill',
        style: 'width:' + (items.length ? (done / items.length) * 100 : 0) + '%'
      })
    ));

    var body = h('div', { class: 'section__body' });
    var list = h('ul', { class: 'items' });
    var shown = 0;
    var lastGroup = null;

    items.forEach(function (item) {
      var isEditingThis = editing && editing.id === item.id;
      if (!isEditingThis && !matches(item)) return;
      shown++;
      if (item.g && item.g !== lastGroup) {
        list.appendChild(h('li', { class: 'group__title', role: 'presentation', text: item.g }));
        lastGroup = item.g;
      }
      list.appendChild(isEditingThis ? renderEditor(item) : renderItem(item));
    });

    if (editing && editing.person === personId && editing.section === sectionId && editing.id === null) {
      list.appendChild(renderEditor(null));
    } else {
      list.appendChild(h('li', {}, h('button', {
        type: 'button',
        class: 'addrow',
        'data-act': 'add-item',
        text: '+ הוספת פריט'
      })));
    }

    if (shown === 0 && (query || filter === 'left')) {
      body.appendChild(h('p', {
        class: 'section__empty',
        text: query ? 'אין התאמות בקטגוריה הזו' : 'הכל נארז כאן 🎉'
      }));
    }

    body.appendChild(list);
    section.appendChild(body);
    return section;
  }

  function renderBoard(personId) {
    var host = document.getElementById('board-' + personId);
    host.textContent = '';
    host.appendChild(h('h2', { class: 'board__print-title', text: PEOPLE_BY_ID[personId].title }));
    DATA.boards[personId].forEach(function (sectionId) {
      host.appendChild(renderSection(personId, sectionId));
    });
  }

  function renderAllBoards() {
    DATA.people.forEach(function (person) { renderBoard(person.id); });
    focusEditor();
  }

  function focusEditor() {
    var field = document.querySelector('.board.is-active .editor__field-title');
    if (field) field.focus();
  }

  /** Counts come from state, never from the DOM, so filters cannot skew them. */
  function updateTallies() {
    var doneAll = 0;
    var totalAll = 0;

    DATA.people.forEach(function (person) {
      var done = 0;
      var total = 0;
      DATA.boards[person.id].forEach(function (sectionId) {
        state.lists[person.id][sectionId].forEach(function (item) {
          total++;
          if (item.d) done++;
        });
      });
      doneAll += done;
      totalAll += total;
      var chip = document.querySelector('[data-count="' + person.id + '"]');
      if (chip) chip.textContent = done + ' / ' + total;
    });

    document.getElementById('tallyText').textContent = doneAll + '/' + totalAll;
    document.getElementById('tallyFull').textContent = doneAll + ' מתוך ' + totalAll + ' פריטים נארזו';
    document.getElementById('wireFill').style.width = (totalAll ? (doneAll / totalAll) * 100 : 0) + '%';
  }

  /** Patch one section's header after a tick, instead of rebuilding it. */
  function updateSectionMeta(personId, sectionId) {
    var node = document.querySelector('.section[data-person="' + personId + '"][data-section="' + sectionId + '"]');
    if (!node) return;
    var items = state.lists[personId][sectionId];
    var done = items.filter(function (item) { return item.d; }).length;
    node.querySelector('.section__count').textContent = done + ' / ' + items.length;
    node.querySelector('.section__bar-fill').style.width = (items.length ? (done / items.length) * 100 : 0) + '%';
    node.classList.toggle('is-complete', items.length > 0 && done === items.length);
  }

  function setBoard(personId) {
    if (editing) { editing = null; renderAllBoards(); }
    state.tab = personId;
    DATA.people.forEach(function (person) {
      var selected = person.id === personId;
      var tab = document.querySelector('.board-tab[data-person="' + person.id + '"]');
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.setAttribute('tabindex', selected ? '0' : '-1');
      document.getElementById('board-' + person.id).classList.toggle('is-active', selected);
    });
    document.querySelector('.shell--main').setAttribute('data-accent', PEOPLE_BY_ID[personId].accent);
    document.getElementById('appbar').setAttribute('data-accent', PEOPLE_BY_ID[personId].accent);
    updateBoardButtons();
    save();
  }

  function updateBoardButtons() {
    var name = PEOPLE_BY_ID[state.tab].name;
    document.getElementById('resetBtn').setAttribute('data-confirm', 'לאפס את ' + name + '?');
    document.getElementById('restoreBtn').setAttribute('data-confirm', 'לשחזר את ' + name + '?');
  }

  function renderCountdown() {
    var host = document.getElementById('countdown');
    var days = daysUntil(DATA.gateDate);
    host.textContent = '';
    if (days < 0) { host.hidden = true; return; }
    host.hidden = false;
    if (days === 0) {
      host.appendChild(h('span', { class: 'countdown__label', text: '🔥 היום נפתחים השערים' }));
      return;
    }
    host.appendChild(h('span', { class: 'countdown__num', text: String(days) }));
    host.appendChild(h('span', {
      class: 'countdown__label',
      text: (days === 1 ? 'יום עד שהשער נפתח' : 'ימים עד שהשער נפתח')
    }));
  }

  /* ==========================================================
     6. EVENTS
     ========================================================== */

  var toastTimer = null;
  function toast(message) {
    var host = document.getElementById('toast');
    host.querySelector('.toast__msg').textContent = message;
    host.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { host.classList.remove('is-visible'); }, 2600);
  }

  /* ---- Two-step confirm, the replacement for window.confirm ---- */

  var armTimer = null;

  function paintButton(button, armed) {
    button.textContent = '';
    if (armed) {
      button.appendChild(icon('check'));
      button.appendChild(document.createTextNode(button.getAttribute('data-confirm') || 'בטוח?'));
      button.classList.add('is-armed');
      button.setAttribute('data-armed', '1');
    } else {
      if (button.getAttribute('data-icon')) button.appendChild(icon(button.getAttribute('data-icon')));
      if (button.getAttribute('data-idle')) button.appendChild(document.createTextNode(button.getAttribute('data-idle')));
      button.classList.remove('is-armed');
      button.removeAttribute('data-armed');
    }
  }

  function disarmAll() {
    clearTimeout(armTimer);
    Array.prototype.forEach.call(document.querySelectorAll('[data-armed="1"]'), function (button) {
      paintButton(button, false);
    });
  }

  /** Returns true when the click should actually run the destructive action. */
  function confirmStep(button) {
    if (button.getAttribute('data-armed') === '1') {
      paintButton(button, false);
      clearTimeout(armTimer);
      return true;
    }
    disarmAll();
    paintButton(button, true);
    armTimer = setTimeout(function () { paintButton(button, false); }, 4000);
    return false;
  }

  /* ---- Checkbox ---- */

  document.addEventListener('change', function (event) {
    var input = event.target;
    if (!input.classList || !input.classList.contains('item__input')) return;
    var found = itemIndex[input.getAttribute('data-id')];
    if (!found) return;

    found.item.d = input.checked;
    var row = input.closest('.item');
    if (row) row.classList.toggle('is-done', input.checked);
    updateSectionMeta(found.person, found.section);
    updateTallies();
    save();

    // In "what's left" mode a ticked item should disappear, but not instantly -
    // the half-second delay lets you see the tick land, and lets you undo a
    // mis-tap before the row goes away.
    var id = found.item.id;
    clearTimeout(leaveTimers[id]);
    if (filter === 'left' && input.checked && row) {
      leaveTimers[id] = setTimeout(function () {
        if (!found.item.d) return;
        row.classList.add('is-leaving');
        setTimeout(function () { if (row.parentNode) row.parentNode.removeChild(row); }, 220);
      }, 550);
    }
  });

  /* ---- Clicks ---- */

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target.closest) return;

    var button = target.closest('button');
    if (button && button.getAttribute('data-armed') !== '1' && !button.hasAttribute('data-confirm')) {
      disarmAll();
    }

    /* Board tabs */
    var tab = target.closest('.board-tab');
    if (tab) { setBoard(tab.getAttribute('data-person')); window.scrollTo(0, 0); return; }

    /* Collapse a section */
    var header = target.closest('[data-act="toggle-section"]');
    if (header) {
      var section = header.closest('.section');
      var key = section.getAttribute('data-person') + '.' + section.getAttribute('data-section');
      var nowCollapsed = !section.classList.contains('is-collapsed');
      section.classList.toggle('is-collapsed', nowCollapsed);
      header.setAttribute('aria-expanded', nowCollapsed ? 'false' : 'true');
      state.collapsed[key] = nowCollapsed;
      save();
      return;
    }

    /* Add an item */
    var addBtn = target.closest('[data-act="add-item"]');
    if (addBtn) {
      var host = addBtn.closest('.section');
      editing = { person: host.getAttribute('data-person'), section: host.getAttribute('data-section'), id: null };
      renderAllBoards();
      return;
    }

    /* Edit an item */
    var editBtn = target.closest('[data-act="edit"]');
    if (editBtn) {
      var found = itemIndex[editBtn.getAttribute('data-id')];
      if (!found) return;
      editing = { person: found.person, section: found.section, id: found.item.id };
      renderAllBoards();
      return;
    }

    /* Delete an item - two steps */
    var deleteBtn = target.closest('[data-act="delete"]');
    if (deleteBtn) {
      if (!confirmStep(deleteBtn)) return;
      var doomed = itemIndex[deleteBtn.getAttribute('data-id')];
      if (!doomed) return;
      var list = state.lists[doomed.person][doomed.section];
      var at = list.indexOf(doomed.item);
      if (at > -1) list.splice(at, 1);
      if (editing && editing.id === doomed.item.id) editing = null;
      rebuildIndex();
      renderAllBoards();
      updateTallies();
      save();
      toast('הפריט נמחק');
      return;
    }

    if (target.closest('[data-act="editor-save"]')) { commitEditor(target.closest('.editor')); return; }
    if (target.closest('[data-act="editor-cancel"]')) { editing = null; renderAllBoards(); return; }
  });

  function commitEditor(editorNode) {
    if (!editing || !editorNode) return;
    var title = editorNode.querySelector('.editor__field-title').value.trim();
    var note = editorNode.querySelector('.editor__field-note').value.trim();

    if (!title) { editing = null; renderAllBoards(); return; }

    if (editing.id) {
      var found = itemIndex[editing.id];
      if (found) { found.item.t = title; found.item.n = note; }
    } else {
      var list = state.lists[editing.person][editing.section];
      // Inherit the last subheading in the section so a new item lands under a
      // sensible group rather than orphaned above them all.
      var lastGroup = list.length ? list[list.length - 1].g : '';
      list.push({ id: customId(), t: title, n: note, g: lastGroup, due: '', d: false });
    }
    editing = null;
    rebuildIndex();
    renderAllBoards();
    updateTallies();
    save();
  }

  /* ---- Keyboard ---- */

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      disarmAll();
      if (editing) { editing = null; renderAllBoards(); }
      return;
    }
    if (!editing) return;
    if (event.key === 'Enter' && event.target.classList && event.target.classList.contains('editor__input')) {
      event.preventDefault();
      commitEditor(event.target.closest('.editor'));
    }
  });

  // Arrow keys move between board tabs, which is the expected behaviour for a
  // tablist and costs very little to support.
  document.getElementById('boards').addEventListener('keydown', function (event) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    var order = DATA.people.map(function (person) { return person.id; });
    var at = order.indexOf(state.tab);
    // The list is right-to-left, so ArrowLeft advances.
    var next = event.key === 'ArrowLeft' ? at + 1 : at - 1;
    if (next < 0 || next >= order.length) return;
    event.preventDefault();
    setBoard(order[next]);
    document.querySelector('.board-tab[data-person="' + order[next] + '"]').focus();
  });

  /* ---- Search and filter ---- */

  var searchInput = document.getElementById('searchInput');
  var searchTimer = null;

  searchInput.addEventListener('input', function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      query = searchInput.value.trim();
      searchInput.closest('.search').classList.toggle('is-filled', query.length > 0);
      renderAllBoards();
      renderCrossBoardHint();
    }, 140);
  });

  document.getElementById('searchClear').addEventListener('click', function () {
    searchInput.value = '';
    query = '';
    searchInput.closest('.search').classList.remove('is-filled');
    renderAllBoards();
    renderCrossBoardHint();
    searchInput.focus();
  });

  Array.prototype.forEach.call(document.querySelectorAll('.filter__btn'), function (button) {
    button.addEventListener('click', function () {
      filter = button.getAttribute('data-filter');
      Array.prototype.forEach.call(document.querySelectorAll('.filter__btn'), function (other) {
        other.setAttribute('aria-pressed', other === button ? 'true' : 'false');
      });
      renderAllBoards();
    });
  });

  /** When a search hits other boards, say so rather than showing an empty page. */
  function renderCrossBoardHint() {
    var host = document.getElementById('crossHint');
    host.textContent = '';
    if (!query) { host.hidden = true; return; }

    var hits = [];
    DATA.people.forEach(function (person) {
      if (person.id === state.tab) return;
      var count = 0;
      DATA.boards[person.id].forEach(function (sectionId) {
        state.lists[person.id][sectionId].forEach(function (item) { if (matches(item)) count++; });
      });
      if (count) hits.push({ person: person, count: count });
    });

    if (!hits.length) { host.hidden = true; return; }
    host.hidden = false;
    host.appendChild(document.createTextNode('גם ב־'));
    hits.forEach(function (hit, at) {
      if (at) host.appendChild(document.createTextNode(', '));
      host.appendChild(h('button', {
        type: 'button',
        class: 'crosshint__link',
        'data-person': hit.person.id,
        text: hit.person.name + ' (' + hit.count + ')'
      }));
    });
  }

  document.getElementById('crossHint').addEventListener('click', function (event) {
    var link = event.target.closest('.crosshint__link');
    if (!link) return;
    setBoard(link.getAttribute('data-person'));
    renderCrossBoardHint();
    window.scrollTo(0, 0);
  });

  /* ---- Edit mode, theme, print ---- */

  document.getElementById('editToggle').addEventListener('click', function () {
    var on = !document.body.classList.contains('is-editing');
    document.body.classList.toggle('is-editing', on);
    this.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (!on && editing) { editing = null; renderAllBoards(); }
    disarmAll();
  });

  function applyTheme() {
    var root = document.documentElement;
    if (state.theme) root.setAttribute('data-theme', state.theme);
    else root.removeAttribute('data-theme');

    var dark = state.theme
      ? state.theme === 'dark'
      : window.matchMedia('(prefers-color-scheme: dark)').matches;

    var button = document.getElementById('themeToggle');
    button.textContent = '';
    button.appendChild(icon(dark ? 'sun' : 'moon'));
    button.setAttribute('aria-label', dark ? 'מעבר למצב בהיר' : 'מעבר למצב כהה');
  }

  document.getElementById('themeToggle').addEventListener('click', function () {
    var dark = state.theme
      ? state.theme === 'dark'
      : window.matchMedia('(prefers-color-scheme: dark)').matches;

    // Suppress transitions for one frame so the new theme snaps in cleanly
    // instead of every element cross-fading its own colour.
    var root = document.documentElement;
    root.classList.add('theme-switching');
    state.theme = dark ? 'light' : 'dark';
    applyTheme();
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { root.classList.remove('theme-switching'); });
    });
    save();
  });

  document.getElementById('printBtn').addEventListener('click', function () { window.print(); });

  /* ---- Reset and restore, both two-step ---- */

  document.getElementById('resetBtn').addEventListener('click', function () {
    if (!confirmStep(this)) return;
    DATA.boards[state.tab].forEach(function (sectionId) {
      state.lists[state.tab][sectionId].forEach(function (item) { item.d = false; });
    });
    renderAllBoards();
    updateTallies();
    save();
    toast('הסימונים של ' + PEOPLE_BY_ID[state.tab].name + ' אופסו');
  });

  document.getElementById('restoreBtn').addEventListener('click', function () {
    if (!confirmStep(this)) return;
    state.lists[state.tab] = seedBoard(state.tab);
    editing = null;
    rebuildIndex();
    renderAllBoards();
    updateTallies();
    save();
    toast('הרשימה המקורית של ' + PEOPLE_BY_ID[state.tab].name + ' שוחזרה');
  });

  /* ---- Share ---- */

  var shareDialog = document.getElementById('shareDialog');
  var shareChecks = document.getElementById('shareChecks');

  function openDialog(dialog) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }
  function closeDialog(dialog) {
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  function refreshShareLink() {
    var url = shareUrl(shareChecks.checked);
    document.getElementById('shareUrl').textContent = url;
    var warning = document.getElementById('shareWarn');
    if (url.length > MAX_URL) {
      warning.hidden = false;
      warning.textContent = 'הקישור ארוך מאוד (' + url.length + ' תווים) ואפליקציות הודעות עלולות לקצץ אותו. נסי לשתף בלי הסימונים.';
    } else {
      warning.hidden = true;
    }
    return url;
  }

  document.getElementById('shareBtn').addEventListener('click', function () {
    if (location.protocol === 'file:') {
      toast('קישורי שיתוף עובדים רק כשהאתר מפורסם ברשת');
    }
    refreshShareLink();
    openDialog(shareDialog);
  });

  shareChecks.addEventListener('change', refreshShareLink);

  document.getElementById('shareCopy').addEventListener('click', function () {
    var url = refreshShareLink();
    var button = this;
    function done() {
      button.textContent = '';
      button.appendChild(icon('check'));
      button.appendChild(document.createTextNode('הועתק'));
      setTimeout(function () {
        button.textContent = '';
        button.appendChild(icon('copy'));
        button.appendChild(document.createTextNode('העתקת הקישור'));
      }, 1800);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done, function () { toast('לא הצלחתי להעתיק - אפשר לסמן ולהעתיק ידנית'); });
    } else {
      toast('לא הצלחתי להעתיק - אפשר לסמן ולהעתיק ידנית');
    }
  });

  var shareNative = document.getElementById('shareNative');
  if (navigator.share) {
    shareNative.hidden = false;
    shareNative.addEventListener('click', function () {
      var url = refreshShareLink();
      navigator.share({ title: 'רשימת האריזה', text: 'הרשימה המעודכנת שלנו', url: url })
        .catch(function () { /* the user dismissed the share sheet */ });
    });
  }

  document.getElementById('shareClose').addEventListener('click', function () { closeDialog(shareDialog); });

  /* ---- Receiving a shared list ---- */

  function readIncoming() {
    var match = /[#&]s=([^&]+)/.exec(location.hash);
    if (!match) return null;
    try { return decodePayload(match[1]); }
    catch (err) { return null; }
  }

  /**
   * Read a share link out of the address bar, then strip it so that a refresh
   * does not keep re-offering the same merge. Called on load, and again on
   * hashchange for when a link is pasted into a tab that is already open.
   */
  function handleIncomingLink() {
    var delta = readIncoming();
    if (!delta) return;
    history.replaceState(null, '', location.pathname + location.search);
    if (delta.v !== SHARE_VERSION) {
      toast('הקישור נוצר בגרסה אחרת של האפליקציה');
      return;
    }
    showIncomingBanner(delta);
    document.getElementById('incoming').scrollIntoView({ block: 'nearest' });
  }

  window.addEventListener('hashchange', handleIncomingLink);

  function showIncomingBanner(delta) {
    var summary = previewDelta(delta);
    var host = document.getElementById('incoming');
    host.textContent = '';

    if (!summary.add && !summary.mod && !summary.del && !summary.checks) {
      host.hidden = true;
      toast('הרשימה שקיבלת זהה לשלך');
      return;
    }

    // Phrased without a verb so it works whoever sent it - the app has no
    // business guessing anyone's grammatical gender.
    var sender = PEOPLE_BY_ID[delta.by] ? 'בעדכון מ' + PEOPLE_BY_ID[delta.by].name + ': ' : 'בעדכון שקיבלת: ';
    var changes = [];
    if (summary.add) changes.push(countPhrase(summary.add, 'פריט אחד חדש', 'פריטים חדשים'));
    if (summary.mod) changes.push(countPhrase(summary.mod, 'פריט אחד עודכן', 'פריטים עודכנו'));
    if (summary.del) changes.push(countPhrase(summary.del, 'פריט אחד נמחק', 'פריטים נמחקו'));

    var body = h('p', { class: 'banner__body' });
    body.appendChild(document.createTextNode(sender));
    body.appendChild(h('strong', { text: changes.length ? changes.join(', ') : 'בלי שינויים בתוכן' }));
    body.appendChild(document.createTextNode('.'));

    var actions = h('div', { class: 'banner__actions' }, [
      h('button', { type: 'button', class: 'btn btn--accent', id: 'incomingApply', text: 'לעדכן את הרשימה שלי' }),
      h('button', { type: 'button', class: 'btn btn--ghost', id: 'incomingSkip', text: 'לא עכשיו' })
    ]);

    if (summary.checks) {
      var checkbox = h('input', { type: 'checkbox', id: 'incomingChecks' });
      actions.appendChild(h('label', { class: 'banner__check', for: 'incomingChecks' }, [
        checkbox,
        document.createTextNode('גם ' + countPhrase(summary.checks, 'סימון אחד', 'סימונים'))
      ]));
    }

    host.appendChild(h('h2', { class: 'banner__title', text: 'קיבלת רשימה מעודכנת' }));
    host.appendChild(body);
    host.appendChild(actions);
    host.hidden = false;

    document.getElementById('incomingApply').addEventListener('click', function () {
      var takeChecks = document.getElementById('incomingChecks');
      applyDelta(delta, takeChecks ? takeChecks.checked : false);
      host.hidden = true;
      renderAllBoards();
      updateTallies();
      save();
      toast('הרשימה עודכנה');
    });

    document.getElementById('incomingSkip').addEventListener('click', function () {
      host.hidden = true;
    });
  }

  /* ---- First run: who is using this device ---- */

  var welcomeDialog = document.getElementById('welcomeDialog');

  Array.prototype.forEach.call(document.querySelectorAll('.who__btn'), function (button) {
    button.addEventListener('click', function () {
      state.me = button.getAttribute('data-person');
      setBoard(state.me);
      closeDialog(welcomeDialog);
      save();
    });
  });

  document.getElementById('whoSkip').addEventListener('click', function () {
    state.me = 'guest';
    closeDialog(welcomeDialog);
    save();
  });

  /* ==========================================================
     7. BOOT
     ========================================================== */

  function boot() {
    var saved = null;
    try { saved = JSON.parse(store.get(STORAGE_KEY)); } catch (err) { saved = null; }
    state = normalise(saved) || freshState();

    rebuildIndex();
    applyTheme();
    renderCountdown();
    renderAllBoards();
    setBoard(state.tab);
    updateTallies();

    if (!store.usable) {
      document.getElementById('saveNote').textContent = 'המכשיר הזה לא שומר - ההתקדמות תיעלם ברענון';
    }

    handleIncomingLink();

    if (!state.me) openDialog(welcomeDialog);
  }

  boot();
})();
