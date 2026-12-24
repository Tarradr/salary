(function () {
    'use strict';

    var STORE_KEY = 'ratib.v1';

    var DEFAULT_ENVELOPES = [
        { name: 'مصاريف البيت', amount: 0 },
        { name: 'ادخار', amount: 0, goal: true },
        { name: 'مصاريف شخصية', amount: 0 },
        { name: 'طوارئ', amount: 0 }
    ];

    var state = loadState();
    var pendingDelete = {};
    var phaseConfirm = false;

    /* ---------------- helpers ---------------- */

    function digitsOnly(value) {
        return String(value == null ? '' : value)
            .replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
            .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06f0); })
            .replace(/[^\d]/g, '');
    }
    function toNumber(value) {
        var d = digitsOnly(value);
        return d ? Number(d) : 0;
    }
    var nf = new Intl.NumberFormat('en-US');
    function fmt(n) { return nf.format(Math.round(Number(n) || 0)); }
    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function todayISO() {
        var d = new Date();
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }
    function uid() { return 'id' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
    function currentMonthKey() {
        var d = new Date();
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
    }
    function nextMonthKey(key) {
        var parts = String(key).split('-');
        var y = Number(parts[0]);
        var m = Number(parts[1]) + 1;
        if (m > 12) { m = 1; y += 1; }
        return y + '-' + pad2(m);
    }
    function addMonths(key, count) {
        var parts = String(key).split('-');
        var y = Number(parts[0]);
        var m = Number(parts[1]) - 1 + count;
        y += Math.floor(m / 12);
        m = ((m % 12) + 12) % 12;
        return y + '-' + pad2(m + 1);
    }
    function lastDayOfMonth(key) {
        var parts = String(key).split('-');
        var d = new Date(Number(parts[0]), Number(parts[1]), 0);
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }
    function monthIndex(key) {
        var parts = String(key).split('-');
        if (parts.length !== 2) return 0;
        return Number(parts[0]) * 12 + (Number(parts[1]) - 1);
    }
    function monthLabel(key) {
        var parts = String(key).split('-');
        if (parts.length !== 2) return key;
        var d = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
        try {
            return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' }).format(d);
        } catch (e) { return key; }
    }
    function dayLabel(iso) {
        if (iso === todayISO()) return 'النهاردة';
        var y = new Date();
        y.setDate(y.getDate() - 1);
        var yesterday = y.getFullYear() + '-' + pad2(y.getMonth() + 1) + '-' + pad2(y.getDate());
        if (iso === yesterday) return 'امبارح';
        var parts = String(iso).split('-');
        if (parts.length !== 3) return iso;
        var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        try {
            return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'short', day: 'numeric', month: 'long' }).format(d);
        } catch (e) { return iso; }
    }
    function h(tag, attrs, children) {
        var node = document.createElement(tag);
        if (attrs) {
            Object.keys(attrs).forEach(function (key) {
                var value = attrs[key];
                if (value == null || value === false) return;
                if (key === 'class') node.className = value;
                else if (key === 'text') node.textContent = value;
                else if (key.indexOf('on') === 0) node.addEventListener(key.slice(2), value);
                else node.setAttribute(key, value === true ? '' : value);
            });
        }
        if (children) {
            [].concat(children).forEach(function (child) {
                if (child == null) return;
                node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
            });
        }
        return node;
    }
    function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
    function byId(id) { return document.getElementById(id); }

    /* ---------------- state ---------------- */

    function defaultEnvelopes() {
        return DEFAULT_ENVELOPES.map(function (item) {
            return { id: uid(), name: item.name, amount: item.amount };
        });
    }
    function newGoal(month) {
        return { id: uid(), name: '', target: 0, months: 12, startMonth: month || currentMonthKey(), envId: '', savedBefore: 0 };
    }
    function normalizeGoalItem(raw, envelopes, month) {
        var goal = newGoal(month);
        if (!raw || typeof raw !== 'object') return goal;
        goal.id = String(raw.id || uid());
        goal.name = String(raw.name == null ? '' : raw.name);
        goal.target = Number(raw.target) || 0;
        var months = Number(raw.months);
        goal.months = months > 0 ? Math.min(600, Math.round(months)) : 12;
        if (typeof raw.startMonth === 'string' && /^\d{4}-\d{2}$/.test(raw.startMonth)) goal.startMonth = raw.startMonth;
        goal.savedBefore = Number(raw.savedBefore) || 0;
        goal.envId = '';
        for (var i = 0; i < envelopes.length; i++) {
            if (envelopes[i].id === raw.envId) { goal.envId = raw.envId; break; }
        }
        return goal;
    }
    function normalizeGoals(saved, envelopes, month) {
        var list = [];
        if (saved && Array.isArray(saved.goals)) {
            saved.goals.forEach(function (item) { list.push(normalizeGoalItem(item, envelopes, month)); });
            return list;
        }
        if (saved && saved.goal && typeof saved.goal === 'object') {
            var legacy = saved.goal;
            if (!legacy.name && !(Number(legacy.target) > 0) && !(Number(legacy.savedBefore) > 0)) return list;
            var migrated = normalizeGoalItem(legacy, envelopes, month);
            if (typeof legacy.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(legacy.date)) {
                migrated.months = Math.max(1, monthIndex(legacy.date.slice(0, 7)) - monthIndex(migrated.startMonth) + 1);
            }
            list.push(migrated);
        }
        return list;
    }
    function starterGoals(envelopes) {
        var savings = null;
        for (var i = 0; i < envelopes.length; i++) {
            if (envelopes[i].name === 'ادخار') { savings = envelopes[i]; break; }
        }
        return ['رأس المال', 'موبايل جديد', 'عربية'].map(function (name, index) {
            var goal = newGoal(currentMonthKey());
            goal.name = name;
            goal.envId = index === 0 && savings ? savings.id : '';
            return goal;
        });
    }
    function defaultPhase(month) {
        return { number: 1, startMonth: month || currentMonthKey(), autoDate: '', phase2: [] };
    }
    function normalizePhase(raw, month) {
        var phase = defaultPhase(month);
        if (!raw || typeof raw !== 'object') return phase;
        if (Number(raw.number) === 2) phase.number = 2;
        if (typeof raw.startMonth === 'string' && /^\d{4}-\d{2}$/.test(raw.startMonth)) phase.startMonth = raw.startMonth;
        if (typeof raw.autoDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.autoDate)) phase.autoDate = raw.autoDate;
        if (Array.isArray(raw.phase2)) {
            phase.phase2 = raw.phase2.filter(function (item) { return item && typeof item === 'object'; }).map(function (item) {
                return {
                    name: String(item.name == null ? '' : item.name),
                    amount: Number(item.amount) || 0,
                    goal: !!item.goal
                };
            });
        }
        return phase;
    }
    function defaultState() {
        var envelopes = defaultEnvelopes();
        return {
            v: 1,
            month: currentMonthKey(),
            salary: 0,
            envelopes: envelopes,
            expenses: [],
            archive: [],
            goals: starterGoals(envelopes),
            phase: defaultPhase()
        };
    }
    function loadState() {
        try {
            var raw = localStorage.getItem(STORE_KEY);
            if (!raw) return defaultState();
            var saved = JSON.parse(raw);
            if (!saved || typeof saved !== 'object') return defaultState();
            var next = defaultState();
            if (typeof saved.month === 'string' && /^\d{4}-\d{2}$/.test(saved.month)) next.month = saved.month;
            next.salary = Number(saved.salary) || 0;
            if (Array.isArray(saved.envelopes) && saved.envelopes.length) {
                next.envelopes = saved.envelopes.filter(function (item) { return item && typeof item === 'object'; }).map(function (item) {
                    return {
                        id: String(item.id || uid()),
                        name: String(item.name == null ? '' : item.name),
                        amount: Number(item.amount) || 0
                    };
                });
                if (!next.envelopes.length) next.envelopes = defaultEnvelopes();
            }
            if (Array.isArray(saved.expenses)) {
                next.expenses = saved.expenses.filter(function (item) { return item && Number(item.amount) > 0; }).map(function (item) {
                    return {
                        id: String(item.id || uid()),
                        date: typeof item.date === 'string' ? item.date : todayISO(),
                        envId: String(item.envId || ''),
                        env: String(item.env || ''),
                        amount: Number(item.amount) || 0,
                        note: String(item.note || '')
                    };
                });
            }
            next.archive = Array.isArray(saved.archive) ? saved.archive : [];
            next.goals = normalizeGoals(saved, next.envelopes, next.month);
            next.phase = normalizePhase(saved.phase, next.month);
            return next;
        } catch (e) {
            return defaultState();
        }
    }
    function save() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* storage full or blocked */ }
    }
    function envelopeById(id) {
        if (!id) return null;
        for (var i = 0; i < state.envelopes.length; i++) {
            if (state.envelopes[i].id === id) return state.envelopes[i];
        }
        return null;
    }
    function goalEnvIds() {
        var ids = {};
        (state.goals || []).forEach(function (goal) { if (goal.envId) ids[goal.envId] = true; });
        return ids;
    }
    function isGoalEnv(id) {
        return !!(id && goalEnvIds()[id]);
    }
    function totals() {
        var allocated = 0;
        state.envelopes.forEach(function (env) { allocated += Number(env.amount) || 0; });
        var spentBy = {};
        var spent = 0;
        var transferred = 0;
        var goalIds = goalEnvIds();
        state.expenses.forEach(function (expense) {
            spentBy[expense.envId] = (spentBy[expense.envId] || 0) + expense.amount;
            if (goalIds[expense.envId]) transferred += expense.amount;
            else spent += expense.amount;
        });
        return {
            salary: state.salary,
            allocated: allocated,
            spent: spent,
            transferred: transferred,
            spentBy: spentBy,
            left: allocated - spent - transferred,
            unallocated: state.salary - allocated
        };
    }
    function goalSavedFor(goal) {
        var sum = Number(goal.savedBefore) || 0;
        if (!goal.envId) return sum;
        state.expenses.forEach(function (expense) {
            if (expense.envId === goal.envId) sum += expense.amount;
        });
        return sum;
    }
    function envName(id) {
        for (var i = 0; i < state.envelopes.length; i++) {
            if (state.envelopes[i].id === id) return state.envelopes[i].name || 'بند';
        }
        return 'بند متمسوح';
    }

    /* ---------------- render ---------------- */

    function renderMonth() {
        byId('monthLabel').textContent = monthLabel(state.month);
    }

    function fact(label, value, tone) {
        return h('div', { class: 'fact' }, [
            h('span', { class: 'fact-label', text: label }),
            h('b', { class: 'fact-value' + (tone ? ' ' + tone : ''), text: value })
        ]);
    }

    function renderFacts() {
        var t = totals();
        var facts = byId('facts');
        clear(facts);
        facts.appendChild(fact('متخصص', fmt(t.allocated) + ' ج.م'));
        facts.appendChild(fact('اتصرف', fmt(t.spent) + ' ج.م'));
        facts.appendChild(fact('فاضل في الظروف', fmt(t.left) + ' ج.م', t.left < 0 ? 'red' : 'teal'));

        var warn = byId('allocWarn');
        if (t.salary === 0 && t.allocated === 0) {
            warn.className = 'note muted';
            warn.textContent = 'اكتب راتبك فوق، وبعدين حط مبلغ قدام كل بند.';
            warn.hidden = false;
        } else if (t.salary > 0 && t.allocated > t.salary) {
            warn.className = 'note danger';
            warn.textContent = 'المتخصص أكتر من الراتب بـ ' + fmt(t.allocated - t.salary) + ' ج.م.';
            warn.hidden = false;
        } else if (t.salary > 0 && t.unallocated > 0) {
            warn.className = 'note muted';
            warn.textContent = 'لسه فيه ' + fmt(t.unallocated) + ' ج.م من الراتب مش متخصصين.';
            warn.hidden = false;
        } else {
            warn.hidden = true;
        }
    }

    function envMeta(env, t) {
        var amount = Number(env.amount) || 0;
        var moved = t.spentBy[env.id] || 0;
        var left = amount - moved;
        var parts = [];
        if (t.salary > 0) parts.push(Math.round((amount / t.salary) * 100) + '% من الراتب');
        parts.push((isGoalEnv(env.id) ? 'اتحوّل للهدف ' : 'اتصرف ') + fmt(moved));
        parts.push((left < 0 ? 'زيادة ' + fmt(-left) : 'فاضل ' + fmt(left)));
        return parts.join(' · ');
    }

    function renderEnvList(focusId) {
        var list = byId('envList');
        var t = totals();
        clear(list);
        if (!state.envelopes.length) {
            list.appendChild(h('p', { class: 'empty', text: 'مفيش بنود. اضغط «أضف بند» واكتب اسم البند ومبلغه.' }));
            return;
        }
        state.envelopes.forEach(function (env) {
            var amount = Number(env.amount) || 0;
            var spent = t.spentBy[env.id] || 0;
            var over = spent > 0 && spent >= amount && !isGoalEnv(env.id);
            var used = amount > 0 ? Math.min(100, Math.round((spent / amount) * 100)) : (spent > 0 ? 100 : 0);
            var confirming = !!pendingDelete[env.id];

            var amountInput = h('input', {
                class: 'env-amount',
                type: 'text',
                inputmode: 'numeric',
                autocomplete: 'off',
                placeholder: '0',
                'data-key': 'amount-' + env.id,
                'aria-label': 'مبلغ ' + (env.name || 'البند')
            });
            amountInput.value = amount ? fmt(amount) : '';
            amountInput.addEventListener('focus', function () {
                amountInput.value = amount ? String(amount) : '';
                setTimeout(function () { try { amountInput.select(); } catch (e) { } }, 0);
            });
            amountInput.addEventListener('input', function () {
                env.amount = toNumber(amountInput.value);
                save();
                refreshNumbers();
            });
            amountInput.addEventListener('blur', function () {
                amountInput.value = env.amount ? fmt(env.amount) : '';
                save();
                refreshNumbers();
            });

            var nameInput = h('input', {
                class: 'env-name',
                type: 'text',
                autocomplete: 'off',
                maxlength: '24',
                'data-key': 'name-' + env.id,
                'aria-label': 'اسم البند'
            });
            nameInput.value = env.name;
            nameInput.addEventListener('input', function () {
                env.name = nameInput.value;
                save();
                renderSelect();
                renderLedger();
            });
            nameInput.addEventListener('blur', function () {
                if (!env.name.trim()) {
                    env.name = 'بند';
                    nameInput.value = env.name;
                    save();
                    renderSelect();
                    renderLedger();
                }
            });

            var deleteButton = h('button', {
                type: 'button',
                class: 'env-del' + (confirming ? ' confirming' : ''),
                'aria-label': 'امسح ' + (env.name || 'البند'),
                onclick: function () {
                    if (spent > 0) {
                        pendingDelete[env.id] = false;
                        flashNote('«' + (env.name || 'البند') + '» فيه حركات مسجّلة. امسح حركاته من السجل الأول.');
                        return;
                    }
                    if (!pendingDelete[env.id]) {
                        pendingDelete[env.id] = true;
                        renderEnvList();
                        setTimeout(function () {
                            if (pendingDelete[env.id]) { pendingDelete[env.id] = false; renderEnvList(); }
                        }, 3200);
                        return;
                    }
                    delete pendingDelete[env.id];
                    state.envelopes = state.envelopes.filter(function (row) { return row.id !== env.id; });
                    save();
                    renderEnvList();
                    renderSelect();
                    renderFacts();
                    renderGoals();
                }
            }, confirming ? 'متأكد؟' : '×');

            var bar = h('i', { 'data-bar': env.id });
            bar.style.width = used + '%';
            var track = h('div', { class: 'bar' + (over ? ' over' : '') }, [bar]);

            list.appendChild(h('div', { class: 'env' + (over ? ' is-over' : '') }, [
                h('div', { class: 'env-row' }, [nameInput, amountInput, deleteButton]),
                h('div', { class: 'env-meta', 'data-meta': env.id, text: envMeta(env, t) }),
                track
            ]));
            if (focusId === env.id) {
                setTimeout(function () { nameInput.focus(); try { nameInput.select(); } catch (e) { } }, 0);
            }
        });
    }

    function refreshNumbers() {
        var t = totals();
        renderFacts();
        state.envelopes.forEach(function (env) {
            var meta = document.querySelector('[data-meta="' + env.id + '"]');
            if (meta) meta.textContent = envMeta(env, t);
            var bar = document.querySelector('[data-bar="' + env.id + '"]');
            if (bar) {
                var amount = Number(env.amount) || 0;
                var spent = t.spentBy[env.id] || 0;
                var used = amount > 0 ? Math.min(100, Math.round((spent / amount) * 100)) : (spent > 0 ? 100 : 0);
                bar.style.width = used + '%';
                var depleted = spent > 0 && spent >= amount && !isGoalEnv(env.id);
                var row = bar.parentNode;
                if (row) row.className = 'bar' + (depleted ? ' over' : '');
                var envBox = bar.closest ? bar.closest('.env') : null;
                if (envBox) envBox.className = 'env' + (depleted ? ' is-over' : '');
            }
        });
        if ((state.goals || []).length) renderGoals();
    }

    function refreshSubmitLabel() {
        var button = document.querySelector('#expenseForm button[type="submit"]');
        if (!button) return;
        button.textContent = isGoalEnv(byId('expEnv').value) ? 'حوّل للهدف' : 'سجّل المصروف';
    }

    function renderSelect() {
        var select = byId('expEnv');
        var current = select.value;
        clear(select);
        state.envelopes.forEach(function (env) {
            var option = h('option', { value: env.id, text: (env.name || 'بند') + (env.amount ? ' — ' + fmt(env.amount) + ' ج.م' : '') });
            select.appendChild(option);
        });
        if (current && state.envelopes.some(function (env) { return env.id === current; })) select.value = current;
        else if (state.envelopes.length) select.value = state.envelopes[0].id;
        refreshSubmitLabel();
    }

    function expenseRow(expense) {
        var name = expense.env || envName(expense.envId);
        var isGoal = isGoalEnv(expense.envId);
        var fallback = isGoal ? 'تحويل للهدف' : name;
        var label = expense.note ? expense.note : fallback;
        var meta = (expense.note ? name : '') + (isGoal ? (expense.note ? ' · هدف' : '') : '');
        var row = h('div', { class: 'ledger-row' }, [
            h('div', { class: 'ledger-text' }, [
                h('span', { class: 'ledger-note', text: label }),
                meta ? h('span', { class: 'ledger-env', text: meta }) : null
            ]),
            h('b', { class: 'ledger-amount', text: fmt(expense.amount) })
        ]);
        var confirming = !!pendingDelete['exp-' + expense.id];
        var remove = h('button', {
            type: 'button',
            class: 'ledger-del' + (confirming ? ' confirming' : ''),
            'aria-label': 'امسح الحركة',
            onclick: function () {
                if (!pendingDelete['exp-' + expense.id]) {
                    pendingDelete['exp-' + expense.id] = true;
                    renderLedger();
                    setTimeout(function () {
                        if (pendingDelete['exp-' + expense.id]) { delete pendingDelete['exp-' + expense.id]; renderLedger(); }
                    }, 3200);
                    return;
                }
                delete pendingDelete['exp-' + expense.id];
                state.expenses = state.expenses.filter(function (item) { return item.id !== expense.id; });
                save();
                renderLedger();
                renderEnvList();
                renderFacts();
                renderGoals();
            }
        }, confirming ? 'متأكد؟' : '×');
        row.appendChild(remove);
        return row;
    }

    function renderLedger() {
        var list = byId('ledger');
        clear(list);
        var items = state.expenses.slice().sort(function (a, b) {
            if (a.date === b.date) return 0;
            return a.date < b.date ? 1 : -1;
        });
        byId('ledgerCount').textContent = items.length ? items.length + ' حركة' : '';
        if (!items.length) {
            list.appendChild(h('p', { class: 'empty', text: 'مفيش حركات لسه. أول ما تسجّل مصروف هيظهر هنا.' }));
            return;
        }
        var groups = [];
        items.forEach(function (expense) {
            var last = groups[groups.length - 1];
            if (!last || last.date !== expense.date) groups.push({ date: expense.date, items: [expense] });
            else last.items.push(expense);
        });
        groups.forEach(function (group) {
            list.appendChild(h('div', { class: 'day' }, [
                h('div', { class: 'day-head', text: dayLabel(group.date) }),
                h('div', { class: 'day-rows' }, group.items.map(expenseRow))
            ]));
        });
    }

    function renderArchive() {
        var card = byId('archiveCard');
        var box = byId('archive');
        clear(box);
        if (!state.archive.length) { card.hidden = true; return; }
        card.hidden = false;
        state.archive.forEach(function (entry) {
            var spent = (entry.expenses || []).reduce(function (total, item) { return total + (Number(item.amount) || 0); }, 0);
            var summary = monthLabel(entry.month) + ' — اتصرف ' + fmt(spent) + ' من ' + fmt(entry.salary || 0) + ' ج.م';
            var body = h('div', { class: 'archive-body' });
            if (!entry.expenses || !entry.expenses.length) {
                body.appendChild(h('p', { class: 'empty', text: 'مفيش حركات في الشهر ده.' }));
            } else {
                entry.expenses.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (item) {
                    body.appendChild(h('div', { class: 'ledger-row quiet' }, [
                        h('div', { class: 'ledger-text' }, [
                            h('span', { class: 'ledger-note', text: item.note || item.env || 'مصروف' }),
                            h('span', { class: 'ledger-env', text: dayLabel(item.date) + (item.note && item.env ? ' · ' + item.env : '') })
                        ]),
                        h('b', { class: 'ledger-amount', text: fmt(item.amount) })
                    ]));
                });
            }
            if (entry.envelopes && entry.envelopes.length) {
                var alloc = entry.envelopes.reduce(function (total, env) { return total + (Number(env.amount) || 0); }, 0);
                body.appendChild(h('p', { class: 'archive-alloc', text: 'المتخصص: ' + fmt(alloc) + ' ج.م على ' + entry.envelopes.length + ' بنود.' }));
            }
            box.appendChild(h('details', { class: 'archive-item' }, [
                h('summary', { text: summary }),
                body
            ]));
        });
    }

    function flashNote(message) {
        var warn = byId('allocWarn');
        warn.className = 'note danger';
        warn.textContent = message;
        warn.hidden = false;
        setTimeout(renderFacts, 4200);
    }

    /* ---------------- phases ---------------- */

    function monthsWord(count) {
        if (count === 1) return 'شهر';
        if (count === 2) return 'شهرين';
        if (count <= 10) return count + ' شهور';
        return count + ' شهر';
    }

    function monthsToGoal(remaining, info, goal) {
        var months = 0;
        var total = 0;
        var monthNo = info.monthNo;
        while (total < remaining && months < 240) {
            var rate = monthNo <= 6 ? Number(goal.plan[0]) || 0 : Number(goal.plan[1]) || 0;
            if (rate <= 0) return Infinity;
            total += rate;
            months += 1;
            monthNo += 1;
        }
        return months;
    }

    function phaseInfo() {
        var phase = state.phase || defaultPhase(state.month);
        var monthNo = Math.max(1, monthIndex(state.month) - monthIndex(phase.startMonth) + 1);
        return {
            number: phase.number,
            monthNo: monthNo,
            monthsLeft: phase.number === 1 ? Math.max(0, 6 - monthNo + 1) : 0,
            elapsed: phase.number === 1 && monthNo > 6
        };
    }

    function phaseChip(name, amount, isGoal) {
        return h('span', { class: 'phase-chip' + (isGoal ? ' is-goal' : '') }, [name, h('b', { text: fmt(amount) })]);
    }

    function renderPhase() {
        var phase = state.phase;
        var info = phaseInfo();
        byId('phaseHint').textContent = info.number === 1
            ? (info.elapsed ? 'المرحلة 1 خلصت' : 'المرحلة 1 · فاضل ' + monthsWord(info.monthsLeft))
            : 'المرحلة 2';

        var hasNext = Array.isArray(phase.phase2) && phase.phase2.length > 0;
        byId('phaseNote').textContent = info.number === 1
            ? (hasNext
                ? (info.elapsed
                    ? 'عدّت 6 شهور على المرحلة 1. اضغط «ابدأ المرحلة 2» عشان البنود تتبدّل لبنود المرحلة 2.'
                    : 'كل مرحلة 6 شهور. لو حدّدت تاريخ بداية المرحلة 2، البنود هتتبدّل لوحدها في التاريخ ده.')
                : 'لسه مفيش بنود محددة للمرحلة 2. ظبّط البنود والمبالغ اللي فوق، وبعدين احفظها كمرحلة 2.')
            : 'المرحلة 2 شغالة. بند الادخار المعلّم هو اللي بيغذّي الهدف.';

        var nowChips = byId('phaseNowChips');
        clear(nowChips);
        state.envelopes.forEach(function (env) {
            nowChips.appendChild(phaseChip(env.name, env.amount, isGoalEnv(env.id)));
        });

        var nextBlock = byId('phaseNextBlock');
        var dateField = byId('phaseDateField');
        var startButton = byId('phaseStartBtn');
        var saveButton = byId('phaseSaveBtn');
        if (info.number === 1) {
            saveButton.hidden = false;
            saveButton.textContent = hasNext ? 'حدّث بنود المرحلة 2' : 'احفظ البنود الحالية كمرحلة 2';
            if (hasNext) {
                nextBlock.hidden = false;
                dateField.hidden = false;
                startButton.hidden = false;
                var nextChips = byId('phaseNextChips');
                clear(nextChips);
                phase.phase2.forEach(function (item) {
                    nextChips.appendChild(phaseChip(item.name, item.amount, !!item.goal));
                });
                byId('phaseDate').value = phase.autoDate || '';
                startButton.textContent = phaseConfirm ? 'متأكد؟ البنود هتتبدّل' : 'ابدأ المرحلة 2';
                startButton.className = 'primary' + (phaseConfirm ? ' is-confirming' : '');
            } else {
                nextBlock.hidden = true;
                dateField.hidden = true;
                startButton.hidden = true;
            }
        } else {
            nextBlock.hidden = true;
            dateField.hidden = true;
            startButton.hidden = true;
            saveButton.hidden = true;
        }
    }

    function applyPhase(number) {
        var template = number === 1 ? DEFAULT_ENVELOPES : (state.phase.phase2 || []);
        if (!template.length) return;
        var previous = state.envelopes.slice();
        var used = {};

        var next = template.map(function (item) {
            var match = null;
            for (var i = 0; i < previous.length; i++) {
                if (!used[previous[i].id] && previous[i].name === item.name) { match = previous[i]; break; }
            }
            var id = match ? match.id : uid();
            used[id] = true;
            return { id: id, name: item.name, amount: item.amount, goal: !!item.goal };
        });
        var oldById = {};
        previous.forEach(function (env) { oldById[env.id] = env; });
        state.envelopes = next.map(function (entry) { return { id: entry.id, name: entry.name, amount: entry.amount }; });
        state.goals.forEach(function (goal) {
            var oldEnv = oldById[goal.envId];
            var mapped = '';
            if (oldEnv) {
                for (var i = 0; i < state.envelopes.length; i++) {
                    if (state.envelopes[i].name === oldEnv.name) { mapped = state.envelopes[i].id; break; }
                }
            }
            goal.envId = mapped;
        });
        state.phase.number = number;
        state.phase.startMonth = state.month;
        state.phase.autoDate = '';
        save();
        renderAll();
    }

    function maybeAutoPhase() {
        var phase = state.phase;
        if (!phase || phase.number !== 1 || !phase.autoDate) return false;
        if (todayISO() >= phase.autoDate) {
            applyPhase(2);
            return true;
        }
        return false;
    }

    function setupPhase() {
        byId('phaseDate').addEventListener('change', function () {
            var value = byId('phaseDate').value;
            state.phase.autoDate = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
            save();
            if (!maybeAutoPhase()) renderPhase();
        });
        byId('phaseSaveBtn').addEventListener('click', function () {
            state.phase.phase2 = state.envelopes.map(function (env) {
                return { name: env.name, amount: Number(env.amount) || 0, goal: isGoalEnv(env.id) };
            });
            save();
            renderPhase();
        });
        byId('phaseStartBtn').addEventListener('click', function () {
            if (!phaseConfirm) {
                phaseConfirm = true;
                renderPhase();
                setTimeout(function () {
                    if (phaseConfirm) { phaseConfirm = false; renderPhase(); }
                }, 4200);
                return;
            }
            phaseConfirm = false;
            applyPhase(2);
        });
    }

    /* ---------------- goals ---------------- */

    function moneyInput(input, onChange) {
        input.addEventListener('focus', function () {
            input.value = digitsOnly(input.value);
            setTimeout(function () { try { input.select(); } catch (e) { } }, 0);
        });
        input.addEventListener('blur', function () {
            var value = toNumber(input.value);
            input.value = value ? fmt(value) : '';
            onChange(value);
        });
    }

    function goalStats(goal) {
        var saved = goalSavedFor(goal);
        var target = Number(goal.target) || 0;
        var remaining = Math.max(0, target - saved);
        var pct = target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0;
        var elapsed = Math.max(0, monthIndex(state.month) - monthIndex(goal.startMonth || state.month));
        var total = Number(goal.months) || 0;
        var monthsLeft = Math.max(0, total - elapsed);
        var needed = monthsLeft > 0 ? Math.ceil(remaining / monthsLeft) : remaining;
        return { saved: saved, target: target, remaining: remaining, pct: pct, monthsLeft: monthsLeft, needed: needed, elapsed: elapsed };
    }

    function goalPlan() {
        var rows = (state.goals || []).map(function (goal) {
            return { goal: goal, stats: goalStats(goal) };
        });
        var byEnv = {};
        rows.forEach(function (row) {
            var id = row.goal.envId;
            if (!id) return;
            if (row.stats.target <= 0 || row.stats.remaining <= 0 || row.stats.needed <= 0) return;
            (byEnv[id] = byEnv[id] || []).push(row);
        });
        var plan = { rows: rows, needed: 0, moving: 0, short: 0, active: 0 };
        Object.keys(byEnv).forEach(function (id) {
            var env = envelopeById(id);
            plan.moving += Number(env && env.amount) || 0;
        });
        rows.forEach(function (row) {
            var stats = row.stats;
            var env = envelopeById(row.goal.envId);
            var peers = row.goal.envId ? (byEnv[row.goal.envId] || []) : [];
            row.peers = peers.length;
            row.envAmount = Number(env && env.amount) || 0;
            if (stats.target > 0 && stats.remaining > 0) plan.active += 1;
            if (stats.target > 0 && stats.remaining > 0) plan.needed += stats.needed;
            if (!env) { row.share = 0; return; }
            if (peers.length <= 1) { row.share = row.envAmount; return; }
            var total = 0;
            peers.forEach(function (peer) { total += peer.stats.needed; });
            row.share = total > 0 ? Math.floor(row.envAmount * (stats.needed / total)) : 0;
        });
        plan.short = Math.max(0, plan.needed - plan.moving);
        plan.byGoal = {};
        rows.forEach(function (row) { plan.byGoal[row.goal.id] = row; });
        return plan;
    }

    function goalCard(goal, row) {
        var stats = row ? row.stats : goalStats(goal);
        var card = h('div', { class: 'goal-card' });

        var nameInput = h('input', { class: 'goal-name', type: 'text', maxlength: '40', autocomplete: 'off', placeholder: 'اسم الهدف', 'aria-label': 'اسم الهدف' });
        nameInput.value = goal.name;
        nameInput.addEventListener('input', function () {
            goal.name = nameInput.value;
            save();
        });

        var confirming = !!pendingDelete['goal-' + goal.id];
        var del = h('button', {
            type: 'button',
            class: 'goal-del' + (confirming ? ' confirming' : ''),
            'aria-label': 'امسح الهدف',
            onclick: function () {
                if (!pendingDelete['goal-' + goal.id]) {
                    pendingDelete['goal-' + goal.id] = true;
                    renderGoals();
                    setTimeout(function () {
                        if (pendingDelete['goal-' + goal.id]) { delete pendingDelete['goal-' + goal.id]; renderGoals(); }
                    }, 3200);
                    return;
                }
                delete pendingDelete['goal-' + goal.id];
                state.goals = state.goals.filter(function (item) { return item.id !== goal.id; });
                save();
                renderAll();
            }
        }, confirming ? 'متأكد؟' : '×');

        card.appendChild(h('div', { class: 'goal-head' }, [nameInput, del]));

        var bar = h('i');
        bar.style.width = stats.pct + '%';
        card.appendChild(h('div', { class: 'goal-line' }, [
            h('span', { class: 'goal-saved' }, [h('b', { text: fmt(stats.saved) }), ' ج.م اتحوّلوا']),
            h('span', { class: 'goal-pct', text: stats.pct + '%' })
        ]));
        card.appendChild(h('div', { class: 'bar goal' + (stats.pct >= 100 ? ' done' : '') }, [bar]));

        var meta;
        if (stats.target <= 0) {
            meta = 'حدّد المبلغ المستهدف والمدة عشان تشوف التقدم.';
        } else if (stats.remaining <= 0) {
            meta = 'وصلت للهدف: ' + fmt(stats.target) + ' ج.م.';
        } else {
            meta = 'فاضل ' + fmt(stats.remaining) + ' ج.م من ' + fmt(stats.target);
            meta += stats.monthsLeft > 0
                ? ' · فاضل ' + monthsWord(stats.monthsLeft) + ' · محتاج ' + fmt(stats.needed) + ' في الشهر'
                : ' · المدة خلصت';
            if (row && row.peers > 1) {
                meta += ' · نصيبه من البند ' + fmt(row.share) + ' في الشهر';
            }
        }
        card.appendChild(h('p', { class: 'goal-meta', text: meta }));

        var warn = '';
        if (stats.target > 0 && stats.remaining > 0) {
            var env = envelopeById(goal.envId);
            var share = row ? row.share : (Number(env && env.amount) || 0);
            var peers = row ? row.peers : 0;
            if (!env) {
                warn = 'اختار البند اللي بيتحوّل منه عشان يتحسب اللي اتحوّل.';
            } else if (stats.monthsLeft <= 0) {
                warn = 'المدة خلصت وفاضل ' + fmt(stats.remaining) + ' ج.م.';
            } else if (share < stats.needed) {
                warn = peers > 1
                    ? 'البند بيتقسم على ' + peers + ' أهداف: نصيبه ' + fmt(share) + ' في الشهر ومحتاج ' + fmt(stats.needed) + '.'
                    : 'البند متخصص له ' + fmt(share) + ' في الشهر، ومحتاج ' + fmt(stats.needed) + '.';
            }
        }
        if (warn) card.appendChild(h('p', { class: 'note danger', text: warn }));

        var targetInput = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: '0', 'aria-label': 'المبلغ المستهدف' });
        targetInput.value = stats.target ? fmt(stats.target) : '';
        moneyInput(targetInput, function (value) {
            goal.target = value;
            save();
            renderAll();
        });

        var monthsInput = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: '12', 'aria-label': 'المدة بالشهور' });
        monthsInput.value = goal.months ? String(goal.months) : '';
        monthsInput.addEventListener('blur', function () {
            var value = toNumber(monthsInput.value);
            goal.months = value > 0 ? Math.min(600, value) : 12;
            monthsInput.value = String(goal.months);
            save();
            renderAll();
        });

        card.appendChild(h('div', { class: 'goal-grid' }, [
            h('div', { class: 'field' }, [h('label', { text: 'المبلغ المستهدف' }), targetInput]),
            h('div', { class: 'field' }, [h('label', { text: 'المدة (شهور)' }), monthsInput])
        ]));

        var select = h('select', { 'aria-label': 'بيتحوّل من بند' });
        select.appendChild(h('option', { value: '', text: 'بدون بند' }));
        state.envelopes.forEach(function (env) {
            select.appendChild(h('option', { value: env.id, text: env.name || 'بند' }));
        });
        select.value = goal.envId || '';
        select.addEventListener('change', function () {
            goal.envId = select.value;
            save();
            renderAll();
        });
        card.appendChild(h('div', { class: 'field' }, [h('label', { text: 'بيتحوّل من بند' }), select]));

        return card;
    }

    function renderGoals() {
        var list = byId('goalList');
        clear(list);
        var goals = state.goals || [];
        byId('goalHint').textContent = goals.length ? goals.length + (goals.length === 1 ? ' هدف' : ' أهداف') : '';
        byId('goalEmpty').hidden = goals.length > 0;
        var plan = goalPlan();
        var summary = byId('goalSummary');
        var warn = byId('goalWarn');
        if (plan.active > 0) {
            summary.hidden = false;
            summary.textContent = 'محتاج في الشهر: ' + fmt(plan.needed) + ' · بيتحوّل للادخار: ' + fmt(plan.moving);
            if (plan.short > 0) {
                warn.hidden = false;
                warn.textContent = 'محتاج ' + fmt(plan.needed) + ' في الشهر، وبيتحوّل للادخار ' + fmt(plan.moving) + ' — ناقص ' + fmt(plan.short) + ' كل شهر.';
            } else {
                warn.hidden = true;
                warn.textContent = '';
            }
        } else {
            summary.hidden = true;
            summary.textContent = '';
            warn.hidden = true;
            warn.textContent = '';
        }
        goals.forEach(function (goal) { list.appendChild(goalCard(goal, plan.byGoal[goal.id])); });
    }

    function setupGoals() {
        byId('addGoalBtn').addEventListener('click', function () {
            var goal = newGoal(state.month);
            state.goals.push(goal);
            save();
            renderGoals();
            var cards = byId('goalList').querySelectorAll('.goal-card');
            var last = cards[cards.length - 1];
            if (last) {
                var input = last.querySelector('.goal-name');
                if (input) input.focus();
            }
        });
    }


    /* ---------------- events ---------------- */

    function setupSalary() {
        var input = byId('salaryInput');
        input.value = state.salary ? fmt(state.salary) : '';
        input.addEventListener('focus', function () {
            input.value = state.salary ? String(state.salary) : '';
            setTimeout(function () { try { input.select(); } catch (e) { } }, 0);
        });
        input.addEventListener('input', function () {
            state.salary = toNumber(input.value);
            save();
            refreshNumbers();
        });
        input.addEventListener('blur', function () {
            input.value = state.salary ? fmt(state.salary) : '';
            save();
            refreshNumbers();
        });
    }

    function setupExpenseForm() {
        var form = byId('expenseForm');
        var amountInput = byId('expAmount');
        var dateInput = byId('expDate');
        var noteInput = byId('expNote');
        var error = byId('expError');
        var submit = form.querySelector('button[type="submit"]');

        dateInput.value = todayISO();
        byId('expEnv').addEventListener('change', refreshSubmitLabel);

        function showError(message) {
            error.textContent = message;
            error.hidden = false;
        }
        function clearError() { error.hidden = true; }

        amountInput.addEventListener('focus', function () {
            amountInput.value = digitsOnly(amountInput.value);
            setTimeout(function () { try { amountInput.select(); } catch (e) { } }, 0);
        });
        amountInput.addEventListener('blur', function () {
            var value = toNumber(amountInput.value);
            amountInput.value = value ? fmt(value) : '';
        });

        form.addEventListener('submit', function (event) {
            event.preventDefault();
            var amount = toNumber(amountInput.value);
            var envId = byId('expEnv').value;
            if (!amount) { showError('اكتب المبلغ الأول.'); amountInput.focus(); return; }
            if (!envId) { showError('مفيش بنود. أضف بند الأول.'); return; }
            var date = dateInput.value && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.value) ? dateInput.value : todayISO();
            var note = noteInput.value.trim().slice(0, 60);

            state.expenses.push({ id: uid(), date: date, envId: envId, env: envName(envId), amount: amount, note: note });
            if (date.slice(0, 7) !== state.month) state.month = date.slice(0, 7);
            save();
            clearError();
            amountInput.value = '';
            noteInput.value = '';
            dateInput.value = todayISO();
            renderMonth();
            renderLedger();
            renderEnvList();
            renderFacts();
            renderGoals();
            submit.textContent = 'اتسجل ✓';
            setTimeout(refreshSubmitLabel, 1400);
        });
    }

    function setupNewMonth() {
        var panel = byId('newMonthPanel');
        var input = byId('newSalary');
        byId('newMonthBtn').addEventListener('click', function () {
            input.value = state.salary ? fmt(state.salary) : '';
            panel.hidden = false;
            setTimeout(function () { try { input.focus(); input.select(); } catch (e) { } }, 50);
        });
        byId('newMonthCancel').addEventListener('click', function () { panel.hidden = true; });
        panel.addEventListener('click', function (event) { if (event.target === panel) panel.hidden = true; });
        byId('newMonthConfirm').addEventListener('click', function () {
            var newSalary = toNumber(input.value);
            state.goals.forEach(function (goal) {
                if (!goal.envId) return;
                var moved = 0;
                state.expenses.forEach(function (expense) {
                    if (expense.envId === goal.envId) moved += expense.amount;
                });
                goal.savedBefore = (Number(goal.savedBefore) || 0) + moved;
            });
            if (state.expenses.length) {
                state.archive.unshift({
                    month: state.month,
                    salary: state.salary,
                    envelopes: state.envelopes.map(function (env) { return { name: env.name, amount: Number(env.amount) || 0 }; }),
                    expenses: state.expenses.map(function (expense) {
                        return { date: expense.date, env: envName(expense.envId), amount: expense.amount, note: expense.note };
                    })
                });
            }
            state.month = nextMonthKey(state.month);
            state.salary = newSalary;
            state.expenses = [];
            save();
            panel.hidden = true;
            setupSalaryValue(newSalary);
            renderMonth();
            renderFacts();
            renderEnvList();
            renderGoals();
            renderSelect();
            renderLedger();
            renderArchive();
            if (!maybeAutoPhase()) renderPhase();
        });
    }

    function setupSalaryValue(value) {
        var input = byId('salaryInput');
        input.value = value ? fmt(value) : '';
    }

    function setupBackup() {
        byId('backupBtn').addEventListener('click', function () {
            var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
            var url = URL.createObjectURL(blob);
            var link = document.createElement('a');
            link.href = url;
            link.download = 'ratib-' + todayISO() + '.json';
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 2400);
        });
        var fileInput = byId('restoreFile');
        byId('restoreBtn').addEventListener('click', function () { fileInput.click(); });
        fileInput.addEventListener('change', function () {
            var file = fileInput.files && fileInput.files[0];
            if (!file) return;
            var reader = new FileReader();
            reader.onload = function () {
                try {
                    var parsed = JSON.parse(String(reader.result));
                    if (!parsed || !Array.isArray(parsed.envelopes)) throw new Error('bad file');
                    if (!window.confirm('هيتم استبدال البيانات الحالية بالنسخة دي. متأكد؟')) return;
                    localStorage.setItem(STORE_KEY, JSON.stringify(parsed));
                    state = loadState();
                    renderAll();
                } catch (e) {
                    window.alert('الملف مش نسخة صالحة من التطبيق.');
                } finally {
                    fileInput.value = '';
                }
            };
            reader.readAsText(file);
        });
    }

    function setupAddEnvelope() {
        byId('addEnvBtn').addEventListener('click', function () {
            var env = { id: uid(), name: 'بند جديد', amount: 0 };
            state.envelopes.push(env);
            save();
            renderEnvList(env.id);
            renderSelect();
            renderFacts();
            renderGoals();
        });
    }

    /* ---------------- boot ---------------- */

    function renderAll() {
        renderMonth();
        setupSalaryValue(state.salary);
        renderFacts();
        renderEnvList();
        renderPhase();
        renderGoals();
        renderSelect();
        renderLedger();
        renderArchive();
    }

    setupSalary();
    setupExpenseForm();
    setupNewMonth();
    setupPhase();
    setupGoals();
    setupBackup();
    setupAddEnvelope();
    renderAll();
    maybeAutoPhase();

    if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('sw.js').catch(function () { });
        });
    }

})();
