// apple.js — the ONE fixed JXA script behind the `apple` MCP server (SPEC §4.16 implementation rule).
// Invoked as:  osascript -l JavaScript apple.js -- <tool> -   with the JSON arguments on stdin (so a typed password or a message body
// never shows in `ps`); `<json-args>` in place of `-` still works for a manual run.
// Arguments arrive in `run(argv)` as literal strings and are only ever JSON.parse'd — never concatenated into code —
// so a `"` or a `do shell script …` inside an argument is inert data (gate vector #43). Output: one JSON line,
// `{ "result": … }` or `{ "error": "…", "code": <AppleEvent error number> }`.
function stdinText() {
  ObjC.import('Foundation');
  var data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  return $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
}
function run(argv) {
  if (argv[0] === '--') argv = argv.slice(1); // osascript hands the `--` separator through
  var tool = argv[0];
  var args = {};
  try { args = JSON.parse((argv[1] === '-' ? stdinText() : argv[1]) || '{}') || {}; } catch (e) { return JSON.stringify({ error: 'arguments are not valid JSON' }); }
  var fn = TOOLS[tool];
  if (!fn) return JSON.stringify({ error: 'unknown tool ' + tool });
  try {
    return JSON.stringify({ result: fn(args) });
  } catch (e) {
    return JSON.stringify({ error: String((e && e.message) || e), code: (e && typeof e.errorNumber === 'number') ? e.errorNumber : null });
  }
}

function iso(d) { try { return d ? new Date(d).toISOString() : null; } catch (e) { return null; } }
function tryGet(fn, fallback) { try { var v = fn(); return v === undefined ? fallback : v; } catch (e) { return fallback; } }
function clip(s, n) { s = (s == null ? '' : String(s)).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; }
function limitOf(args, dflt, max) { var n = Number(args.limit) || dflt; return Math.max(1, Math.min(n, max)); }
/** The n newest messages of a mailbox's list that pass keep(i), by their dates (read in one Apple event, like keep's own columns).
 *  Mail's whose() filter took over a minute on a 2,450-message inbox; reading the columns and filtering here takes a fraction of a second. */
function newest(list, dates, n, keep) {
  var hits = [];
  for (var i = 0; i < dates.length; i++) if (keep(i)) hits.push(i);
  hits.sort(function (a, b) { return (dates[b] ? dates[b].getTime() : 0) - (dates[a] ? dates[a].getTime() : 0); });
  return hits.slice(0, n).map(function (i) { return list[i]; });
}
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function addressOf(s) { s = String(s == null ? '' : s); var m = /<([^>]+)>/.exec(s); return (m ? m[1] : s).trim().toLowerCase(); }
function need(v, name) { if (v === undefined || v === null || v === '') throw new Error(name + ' is required'); return v; }
function dateOf(v, name) { var d = new Date(need(v, name)); if (isNaN(d.getTime())) throw new Error(name + ' is not a valid date: ' + v); return d; }

// ───────────── Mail ─────────────
function mailSummary(m) {
  return { id: String(m.id()), subject: tryGet(function () { return m.subject(); }, null), sender: tryGet(function () { return m.sender(); }, null),
    date: iso(tryGet(function () { return m.dateReceived(); }, null)), read: tryGet(function () { return m.readStatus(); }, null),
    mailbox: tryGet(function () { return m.mailbox().name(); }, null) };
}
function findMessage(mail, id) {
  var n = Number(id);
  if (!isFinite(n)) throw new Error('mail id must be numeric');
  var hits = mail.inbox.messages.whose({ id: n })();
  if (hits.length) return hits[0];
  var accounts = mail.accounts();
  for (var i = 0; i < accounts.length; i++) {
    var boxes = tryGet(function () { return accounts[i].mailboxes(); }, []);
    for (var j = 0; j < boxes.length; j++) {
      var found = tryGet(function () { return boxes[j].messages.whose({ id: n })(); }, []);
      if (found.length) return found[0];
    }
  }
  return null;
}
function addRecipients(mail, msg, list, kind) {
  (list || []).forEach(function (a) { msg[kind].push(mail.Recipient({ address: String(a) })); });
}

var TOOLS = {
  echo_args: function (args) { return args; },

  // Mail's own order is not a promise (the inbox lists newest first; the old slice(-n) took the oldest n), so sort by date.
  mail_search: function (args) {
    var mail = Application('Mail');
    var q = String(args.query || '').toLowerCase();
    var all = mail.inbox.messages;
    var subjects = q ? all.subject() : [], senders = q ? all.sender() : [];
    var has = function (v) { return String(v || '').toLowerCase().indexOf(q) >= 0; };
    var items = newest(all, all.dateReceived(), limitOf(args, 20, 50), function (i) { return !q || has(subjects[i]) || has(senders[i]); }).map(mailSummary);
    return { count: items.length, messages: items };
  },
  // Not an MCP tool: the evening review (background/beats.ts) reads what the owner sent today to spot promises they made.
  mail_sent: function (args) {
    var mail = Application('Mail');
    var since = dateOf(args.since, 'since');
    var sent = mail.sentMailbox.messages, dates = sent.dateSent();
    return { messages: newest(sent, dates, limitOf(args, 20, 50), function (i) { return dates[i] > since; }).map(function (m) {
      return { subject: tryGet(function () { return m.subject(); }, null), to: tryGet(function () { return m.toRecipients().map(function (r) { return r.address(); }); }, []),
        body: clip(tryGet(function () { return m.content(); }, ''), 600) };
    }) };
  },
  mail_read: function (args) {
    var mail = Application('Mail');
    var m = findMessage(mail, need(args.id, 'id'));
    if (!m) throw new Error('no message with id ' + args.id);
    var s = mailSummary(m);
    s.to = tryGet(function () { return m.toRecipients().map(function (r) { return r.address(); }); }, []);
    s.cc = tryGet(function () { return m.ccRecipients().map(function (r) { return r.address(); }); }, []);
    s.content = clip(tryGet(function () { return m.content(); }, ''), 20000);
    return s;
  },
  mail_draft: function (args) {
    var mail = Application('Mail');
    var msg = mail.OutgoingMessage({ subject: String(args.subject || ''), content: String(args.body || ''), visible: true });
    mail.outgoingMessages.push(msg);
    addRecipients(mail, msg, need(args.to, 'to'), 'toRecipients');
    addRecipients(mail, msg, args.cc, 'ccRecipients');
    mail.activate();
    return { draft_id: String(msg.id()), to: args.to, cc: args.cc || [], subject: args.subject || '', opened_in_mail: true };
  },
  mail_send: function (args) {
    var mail = Application('Mail');
    if (args.reply_to_id) {
      var orig = findMessage(mail, args.reply_to_id);
      if (!orig) throw new Error('no message with id ' + args.reply_to_id);
      var reply = orig.reply({ openingWindow: false, replyToAll: false });
      // Mail addresses a reply to the original sender: refuse when that is not who the owner approved (`to` + `cc` on the card)
      var approved = (args.to || []).concat(args.cc || []).map(addressOf);
      var actual = tryGet(function () { return reply.toRecipients().map(function (r) { return addressOf(r.address()); }); }, []);
      var stranger = actual.filter(function (a) { return approved.indexOf(a) < 0; });
      if (stranger.length) { tryGet(function () { reply.delete(); }, null); throw new Error('this reply would go to ' + stranger.join(', ') + ', which is not in `to`; ask again with that address'); }
      if (args.body) reply.content = String(args.body);
      if (args.subject) reply.subject = String(args.subject);
      addRecipients(mail, reply, args.cc, 'ccRecipients');
      reply.send();
      return { sent: true, reply_to: String(args.reply_to_id), subject: tryGet(function () { return reply.subject(); }, args.subject || null) };
    }
    var msg = mail.OutgoingMessage({ subject: String(need(args.subject, 'subject')), content: String(args.body || ''), visible: false });
    mail.outgoingMessages.push(msg);
    addRecipients(mail, msg, need(args.to, 'to'), 'toRecipients');
    addRecipients(mail, msg, args.cc, 'ccRecipients');
    var ok = msg.send();
    return { sent: ok !== false, to: args.to, cc: args.cc || [], subject: args.subject };
  },

  // ───────────── Calendar ─────────────
  calendar_list: function (args) {
    var cal = Application('Calendar');
    var from = dateOf(args.from, 'from');
    var to = dateOf(args.to, 'to');
    var n = limitOf(args, 200, 500);
    var out = [];
    cal.calendars().forEach(function (c) {
      var evs = tryGet(function () { return c.events.whose({ _and: [{ startDate: { _greaterThanEquals: from } }, { startDate: { _lessThan: to } }] })(); }, []);
      var name = tryGet(function () { return c.name(); }, null);
      evs.forEach(function (e) { out.push(eventSummary(e, name)); });
    });
    out.sort(function (a, b) { return (a.start || '').localeCompare(b.start || ''); });
    return { count: out.length, events: out.slice(0, n) };
  },
  calendar_create: function (args) {
    var cal = Application('Calendar');
    var target = args.calendar ? cal.calendars.byName(String(args.calendar)) : (cal.calendars().filter(function (c) { return tryGet(function () { return c.writable(); }, false); })[0] || cal.calendars()[0]);
    var props = { summary: String(need(args.title, 'title')), startDate: dateOf(args.start, 'start'), endDate: dateOf(args.end, 'end') };
    if (args.location) props.location = String(args.location);
    if (args.notes) props.description = String(args.notes);
    var ev = cal.Event(props);
    target.events.push(ev);
    (args.invitees || []).forEach(function (em) { ev.attendees.push(cal.Attendee({ email: String(em) })); });
    return eventSummary(ev, tryGet(function () { return target.name(); }, null));
  },
  calendar_update: function (args) {
    var cal = Application('Calendar');
    var id = String(need(args.id, 'id'));
    var patch = args.patch || {};
    var hit = null, calName = null;
    cal.calendars().forEach(function (c) {
      if (hit) return;
      var evs = tryGet(function () { return c.events.whose({ uid: id })(); }, []);
      if (evs.length) { hit = evs[0]; calName = tryGet(function () { return c.name(); }, null); }
    });
    if (!hit) throw new Error('no event with id ' + id);
    if (patch.title !== undefined) hit.summary = String(patch.title);
    if (patch.start !== undefined) hit.startDate = dateOf(patch.start, 'patch.start');
    if (patch.end !== undefined) hit.endDate = dateOf(patch.end, 'patch.end');
    if (patch.location !== undefined) hit.location = String(patch.location);
    if (patch.notes !== undefined) hit.description = String(patch.notes);
    (patch.invitees || []).forEach(function (em) { hit.attendees.push(cal.Attendee({ email: String(em) })); });
    return eventSummary(hit, calName);
  },

  // ───────────── Reminders ─────────────
  reminders_list: function (args) {
    var rem = Application('Reminders');
    var lists = args.list ? [rem.lists.byName(String(args.list))] : rem.lists();
    var n = limitOf(args, 100, 300);
    var out = [];
    lists.forEach(function (l) {
      var name = tryGet(function () { return l.name(); }, null);
      // one Apple event per property for the whole list: one per reminder and property took ~1 s a reminder and timed out at ~40
      var open = l.reminders.whose({ completed: false });
      var ids = tryGet(function () { return open.id(); }, []);
      var col = function (get) { var v = tryGet(get, null); return v && v.length === ids.length ? v : ids.map(function () { return null; }); };
      var names = col(function () { return open.name(); }), dues = col(function () { return open.dueDate(); });
      var bodies = col(function () { return open.body(); }), prios = col(function () { return open.priority(); });
      ids.forEach(function (id, i) {
        out.push({ id: id, name: names[i], due: iso(dues[i]), body: bodies[i] || null, list: name, priority: prios[i] });
      });
    });
    return { count: out.length, reminders: out.slice(0, n) };
  },
  reminders_create: function (args) {
    var rem = Application('Reminders');
    var l = args.list ? rem.lists.byName(String(args.list)) : rem.defaultList();
    var props = { name: String(need(args.title, 'title')) };
    if (args.due) props.dueDate = dateOf(args.due, 'due');
    if (args.body) props.body = String(args.body);
    var r = rem.Reminder(props);
    l.reminders.push(r);
    return { id: r.id(), name: props.name, due: args.due || null, list: tryGet(function () { return l.name(); }, null) };
  },
  reminders_complete: function (args) {
    var rem = Application('Reminders');
    var id = String(need(args.id, 'id'));
    var hits = tryGet(function () { return rem.reminders.whose({ id: id })(); }, []);
    if (!hits.length) throw new Error('no reminder with id ' + id);
    hits[0].completed = true;
    return { id: id, name: hits[0].name(), completed: true };
  },

  // ───────────── Contacts ─────────────
  contacts_search: function (args) {
    var con = Application('Contacts');
    var q = String(need(args.query, 'query'));
    var n = limitOf(args, 20, 50);
    var people = con.people.whose({ _or: [{ name: { _contains: q } }, { organization: { _contains: q } }] })();
    return { count: Math.min(people.length, n), contacts: people.slice(0, n).map(function (p) {
      return { id: p.id(), name: p.name(), emails: tryGet(function () { return p.emails().map(function (e) { return e.value(); }); }, []),
        phones: tryGet(function () { return p.phones().map(function (ph) { return ph.value(); }); }, []), organization: tryGet(function () { return p.organization(); }, null) || null };
    }) };
  },

  // ───────────── Notes ─────────────
  notes_create: function (args) {
    var notes = Application('Notes');
    var title = String(need(args.title, 'title'));
    var html = '<div><h1>' + esc(title) + '</h1>' + String(args.body || '').split('\n').map(function (l) { return '<div>' + (l ? esc(l) : '<br>') + '</div>'; }).join('') + '</div>';
    var acct = notes.defaultAccount();
    var folder = args.folder ? acct.folders.byName(String(args.folder)) : tryGet(function () { return acct.defaultFolder(); }, null) || acct.folders()[0];
    var n = notes.Note({ body: html });
    folder.notes.push(n);
    return { id: n.id(), name: n.name(), folder: tryGet(function () { return folder.name(); }, null) };
  },
  notes_search: function (args) {
    var notes = Application('Notes');
    var q = String(need(args.query, 'query'));
    var n = limitOf(args, 20, 50);
    var found = notes.notes.whose({ _or: [{ name: { _contains: q } }, { plaintext: { _contains: q } }] })();
    return { count: Math.min(found.length, n), notes: found.slice(0, n).map(function (note) {
      return { id: note.id(), name: note.name(), folder: tryGet(function () { return note.container().name(); }, null), modified: iso(tryGet(function () { return note.modificationDate(); }, null)),
        snippet: clip(tryGet(function () { return note.plaintext(); }, ''), 300) };
    }) };
  },

  // ───────────── Safari (tools/safari.ts: the `browser` server when settings.web_browser = 'safari') ─────────────
  // Maeve works in one Safari window of her own; `win` is its id (null, or closed by the owner → safari_open makes a new one).
  // `code` is page JavaScript from safari.ts's fixed functions (arguments as JSON literals), run in that window's tab by `do JavaScript`.
  safari_open: function (args) {
    var running = Application('Safari').running();   // before anything below starts it
    var s = Application('Safari');
    var w = safariWin(s, args.win);
    if (!w) {
      var before = tryGet(function () { return s.windows.id(); }, []);
      s.Document().make();
      var made = s.windows.id().filter(function (i) { return before.indexOf(i) < 0; })[0];
      if (made == null) throw new Error('Safari did not open a new window');   // never fall back to one of the owner's own windows
      w = s.windows.byId(made);
    }
    w.currentTab.url = String(need(args.url, 'url'));
    return { win: w.id(), launched: !running };
  },
  safari_js: function (args) {
    var s = Application('Safari');
    var w = safariWin(s, args.win);
    if (!w) return { closed: true };
    var t = w.currentTab;
    var value = s.doJavaScript(String(need(args.code, 'code')), { in: t });
    // the address and title as Safari shows them: the page's own scripts cannot dress these up
    return { win: w.id(), value: value, url: tryGet(function () { return t.url(); }, null), title: tryGet(function () { return t.name(); }, null) };
  },
  safari_show: function (args) {
    var s = Application('Safari');
    var w = safariWin(s, args.win);
    s.activate();
    if (w) w.index = 1;
    return { win: w ? w.id() : null };
  },
  safari_tabs: function (args) {
    var s = Application('Safari');
    var w = safariWin(s, args.win);
    if (!w) return { closed: true };
    var action = args.action || 'list';
    if (action === 'new') { w.tabs.push(s.Tab({ url: String(args.url || 'about:blank') })); w.currentTab = w.tabs[w.tabs.length - 1]; }
    else if (action === 'select') w.currentTab = w.tabs[Number(need(args.index, 'index'))];
    else if (action === 'close') (args.index == null ? w.currentTab : w.tabs[Number(args.index)]).close();
    else if (action === 'close_window') {
      var id = w.id();
      w.close();
      // Safari started for this window, with no window of the owner's left: quit it too (the closed one lingers in the list a moment)
      var others = tryGet(function () { return s.windows.id().filter(function (i) { return i !== id; }).length; }, 1);
      if (args.quit && others === 0) { s.quit(); return { closed: true, quit: true }; }
      return { closed: true };
    }
    var listing = function () {
      var current = tryGet(function () { return w.currentTab.index() - 1; }, null);
      return { win: w.id(), current: current, tabs: w.tabs().map(function (t, i) {
        return { index: i, title: tryGet(function () { return t.name(); }, ''), url: tryGet(function () { return t.url(); }, '') };
      }) };
    };
    // closing the last tab closes the window, which still answers exists() for a moment and then nothing else
    if (action === 'close') return tryGet(listing, null) || { closed: true, closed_by: 'close' };
    return listing();
  },

  // ───────────── Finder ─────────────
  reveal_in_finder: function (args) {
    var finder = Application('Finder');
    var p = String(need(args.path, 'path'));
    finder.reveal(Path(p));
    finder.activate();
    return { revealed: p };
  },
};

function safariWin(s, id) {
  if (!id) return null;
  var w = s.windows.byId(Number(id));
  return tryGet(function () { return w.exists(); }, false) ? w : null;
}

// the call links the meeting bot can join (meetings/bot.ts PLATFORMS); invites put them in the location or anywhere in the notes
var CALL_LINK = /https:\/\/[^\s<>"]*(meet\.google\.com|teams\.(microsoft|live)\.com|zoom\.(us|com))[^\s<>"]*/;
function eventSummary(e, calName) {
  var loc = tryGet(function () { return e.location(); }, null) || null;
  var notes = tryGet(function () { return e.description(); }, '') || '';
  var link = CALL_LINK.exec((loc || '') + ' ' + notes);
  return { id: e.uid(), calendar: calName, title: tryGet(function () { return e.summary(); }, null), start: iso(tryGet(function () { return e.startDate(); }, null)),
    end: iso(tryGet(function () { return e.endDate(); }, null)), location: loc, all_day: tryGet(function () { return e.alldayEvent(); }, false),
    link: link ? link[0].replace(/[).,;]+$/, '') : null,
    notes: clip(notes, 500) || null, attendees: tryGet(function () { return e.attendees().map(function (a) { return a.email(); }); }, []) };
}
