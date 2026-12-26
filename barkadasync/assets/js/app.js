(() => {
    "use strict";

    const $ = (id) => document.getElementById(id);
    const qa = (sel) => Array.from(document.querySelectorAll(sel));
    const esc = (s) =>
        String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const peso = (cents) => "₱" + (cents / 100).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const toCents = (n) => Math.round(Number(n) * 100);

    const API = "api.php";
    const NET_ERR = "Could not reach api.php. Run the project with a PHP server (e.g. `php -S localhost:8000`) and open it through http://, not file://.";

    async function request(url, options) {
        const res = await fetch(url, options);
        const text = await res.text();
        let data;
        try {
            data = JSON.parse(text);
        } catch (e) {
            throw new Error(NET_ERR);
        }
        return { data, text };
    }

    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
        } catch (e) {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand("copy"); } catch (_) { /* ignore */ }
            ta.remove();
        }
    }

    function flashButton(btn, html, original) {
        btn.innerHTML = html;
        setTimeout(() => (btn.innerHTML = original), 1800);
    }

    // small message that fades away (used instead of alert popups)
    function toast(msg, kind = "danger") {
        let box = $("toastBox");
        if (!box) {
            box = document.createElement("div");
            box.id = "toastBox";
            box.className = "toast-box";
            box.setAttribute("aria-live", "polite");
            document.body.appendChild(box);
        }
        const t = document.createElement("div");
        t.className = `app-toast ${kind}`;
        t.textContent = msg;
        box.appendChild(t);
        setTimeout(() => t.remove(), 4500);
    }

    // "₱1,200.50" -> 1200.5
    const parseNum = (v) => parseFloat(String(v).replace(/[₱,\s]/g, ""));

    /* ---------- recent rooms (localStorage, optional) ---------- */
    function getRecent() {
        try { return JSON.parse(localStorage.getItem("barkadasync_recent") || "[]"); } catch (e) { return []; }
    }
    function saveRecent(id, title) {
        try {
            const list = getRecent().filter((r) => r.id !== id);
            list.unshift({ id, title });
            localStorage.setItem("barkadasync_recent", JSON.stringify(list.slice(0, 5)));
        } catch (e) { /* storage unavailable */ }
    }

    /* =====================================================
       HOME PAGE
    ===================================================== */
    function initHome() {
        $("createRoomForm").addEventListener("submit", async (e) => {
            e.preventDefault();
            const btn = e.target.querySelector("button[type=submit]");
            btn.disabled = true;
            try {
                const fd = new FormData();
                fd.append("action", "create_room");
                fd.append("title", $("roomTitleInput").value);
                fd.append("members", $("membersInput").value);
                const { data } = await request(API, { method: "POST", body: fd });
                if (data.room_id) {
                    window.location.href = `room.html?id=${data.room_id}&new=1`;
                } else {
                    toast(data.error || "Something went wrong.");
                }
            } catch (err) {
                toast(err.message);
            } finally {
                btn.disabled = false;
            }
        });

        $("joinRoomForm").addEventListener("submit", async (e) => {
            e.preventDefault();
            let code = $("joinCodeInput").value.trim().toLowerCase();
            const fromLink = code.match(/[?&]id=([a-z0-9]+)/); // people may paste the whole room link
            if (fromLink) code = fromLink[1];
            code = code.replace(/[^a-z0-9]/g, "");
            if (!/^[a-f0-9]{6}$/.test(code)) {
                return toast("Room codes have 6 characters (numbers and letters A–F). Check the code and try again.");
            }
            try {
                const { data } = await request(`${API}?id=${encodeURIComponent(code)}`);
                if (!data.error) {
                    window.location.href = `room.html?id=${code}`;
                } else {
                    toast(data.error === "Room not found" ? "Room code not found. Double-check the code." : data.error);
                }
            } catch (err) {
                toast(err.message);
            }
        });

        const recent = getRecent();
        if (recent.length) {
            $("recentWrap").classList.remove("d-none");
            $("recentRooms").innerHTML = recent
                .map(
                    (r) => `<a class="recent-item d-flex justify-content-between align-items-center text-decoration-none" href="room.html?id=${esc(r.id)}">
                        <span class="fw-semibold">${esc(r.title)}</span>
                        <span class="text-primary small fw-bold">#${esc(r.id.toUpperCase())}</span>
                    </a>`
                )
                .join("");
        }
    }

    /* =====================================================
       ROOM PAGE
    ===================================================== */
    let ROOM_ID = null;
    let room = null;
    let lastRaw = "";
    let saving = false;
    let activeFilter = "All";
    let lastMembersSig = null;
    let latestSettlements = [];
    let latestOwes = [];
    let latestPaid = {};
    let latestShare = {};
    let searchTerm = "";
    let linkedItemId = null;
    let stateVersion = 0;
    let pollTimer = null;

    function initRoom() {
        const params = new URLSearchParams(location.search);
        ROOM_ID = (params.get("id") || "").toLowerCase();
        if (!/^[a-f0-9]{6}$/.test(ROOM_ID)) {
            location.href = "index.html";
            return;
        }
        if (params.get("new")) {
            toast("Room ready! Tap “Copy Room Link” and send it to your barkada.", "success");
            history.replaceState(null, "", `room.html?id=${ROOM_ID}`);
        }

        fetchRoom();
        pollTimer = setInterval(() => {
            if (!saving && !document.hidden) fetchRoom();
        }, 4000);
        document.addEventListener("visibilitychange", () => {
            if (!document.hidden) fetchRoom();
        });

        $("copyLinkBtn").addEventListener("click", async () => {
            await copyText(`${location.origin}${location.pathname}?id=${ROOM_ID}`);
            flashButton($("copyLinkBtn"), '<i class="bi bi-check2 me-1"></i> Link Copied!', '<i class="bi bi-share me-1"></i> Copy Room Link');
        });

        $("copySummaryBtn").addEventListener("click", async () => {
            if (!room) return;
            await copyText(buildSummary());
            flashButton($("copySummaryBtn"), '<i class="bi bi-check2 me-1"></i>Copied!', '<i class="bi bi-clipboard me-1"></i>Copy Summary');
        });

        $("renameRoomBtn").addEventListener("click", () => {
            if (!room) return;
            const title = prompt("Room name:", room.title);
            if (title !== null && title.trim()) send({ action: "rename_room", title: title.trim() });
        });

        $("clearCheckedBtn").addEventListener("click", () => {
            if (!room || !room.checklist.some((i) => i.checked)) return;
            if (confirm("Remove all completed items?")) send({ action: "clear_checked" });
        });

        $("toggleAllSplit").addEventListener("click", (e) => {
            e.preventDefault();
            const boxes = qa(".split-member-checkbox");
            const allOn = boxes.every((b) => b.checked);
            boxes.forEach((b) => (b.checked = !allOn));
        });

        $("itemSearch").addEventListener("input", (e) => {
            searchTerm = e.target.value.trim().toLowerCase();
            renderChecklist();
        });

        $("unlinkItem").addEventListener("click", (e) => {
            e.preventDefault();
            setLinkedItem(null);
        });

        qa(".filter-btn").forEach((btn) =>
            btn.addEventListener("click", () => {
                qa(".filter-btn").forEach((b) => {
                    b.classList.remove("btn-primary");
                    b.classList.add("btn-outline-secondary");
                });
                btn.classList.remove("btn-outline-secondary");
                btn.classList.add("btn-primary");
                activeFilter = btn.dataset.filter;
                renderChecklist();
            })
        );

        /* forms */
        $("addMemberForm").addEventListener("submit", async (e) => {
            e.preventDefault();
            const input = $("newMemberInput");
            const member = input.value.trim();
            if (!member) return;
            if (await send({ action: "add_member", member })) input.value = "";
        });

        $("addChecklistForm").addEventListener("submit", async (e) => {
            e.preventDefault();
            const ok = await send({
                action: "add_item",
                text: $("itemText").value,
                qty: $("itemQty").value || "1",
                category: $("itemCategory").value,
                assignee: $("itemAssignee").value,
            });
            if (ok) {
                $("itemText").value = "";
                $("itemQty").value = "1";
                $("itemText").focus();
            }
        });

        $("addExpenseForm").addEventListener("submit", async (e) => {
            e.preventDefault();
            const title = $("expenseTitle").value.trim();
            const amount = $("expenseAmount").value;
            const paid_by = $("expensePaidBy").value;
            const split_between = qa(".split-member-checkbox:checked").map((cb) => cb.value);

            if (!title || !(parseFloat(amount) > 0)) return toast("Enter a valid expense title and amount.");
            if (!paid_by) return toast("Select who paid for this expense.");
            if (!split_between.length) return toast("Select at least one person to split this expense.");

            const payload = { action: "add_expense", title, amount, paid_by, split_between: JSON.stringify(split_between) };
            if (linkedItemId) payload.item_id = linkedItemId;
            const ok = await send(payload);
            if (ok) {
                setLinkedItem(null);
                $("expenseTitle").value = "";
                $("expenseAmount").value = "";
                $("expenseTitle").focus();
            }
        });

        /* checklist checkbox toggle */
        document.addEventListener("change", (e) => {
            const cb = e.target.closest(".item-check");
            if (cb) send({ action: "toggle_item", item_id: cb.dataset.id });
        });

        /* delegated button clicks */
        document.addEventListener("click", async (e) => {
            const btn = e.target.closest("[data-act]");
            if (!btn) return;
            const id = btn.dataset.id;

            switch (btn.dataset.act) {
                case "edit-item": return editItem(id);
                case "log-expense": return logExpenseFromItem(id);
                case "remove-member":
                    if (confirm(`Remove ${btn.dataset.member} from this room?`)) send({ action: "remove_member", member: btn.dataset.member });
                    return;
                case "delete-item":
                    if (confirm("Delete this item?")) send({ action: "delete_item", item_id: id });
                    return;
                case "edit-exp": return editExpense(id);
                case "delete-exp": {
                    const hasPay = (room.payments || []).length > 0;
                    const msg = hasPay
                        ? "Delete this expense? Recorded payments will also be reset because they no longer match."
                        : "Delete this expense?";
                    if (confirm(msg)) send({ action: "delete_expense", expense_id: id });
                    return;
                }
                case "reset-pay":
                    if (confirm("Clear all recorded payments in this room?")) send({ action: "clear_payments" });
                    return;
                case "undo-pay": return send({ action: "delete_payment", payment_id: id });
                case "mark-paid": {
                    btn.disabled = true;
                    btn.textContent = "Saving...";
                    const ok = await send({
                        action: "record_payment",
                        from: btn.dataset.from,
                        to: btn.dataset.to,
                        amount: (Number(btn.dataset.cents) / 100).toFixed(2),
                    });
                    if (!ok) {
                        btn.disabled = false;
                        btn.textContent = "Mark Paid";
                    }
                }
            }
        });
    }

    async function fetchRoom() {
        const version = stateVersion;
        try {
            const { data, text } = await request(`${API}?id=${encodeURIComponent(ROOM_ID)}`);
            if (saving || version !== stateVersion) return; // an edit happened meanwhile, so this answer is old
            setSync(true);
            if (data.error === "Room not found") return showRoomMissing();
            if (data.error) return setSync(false);
            if (text === lastRaw) return;
            lastRaw = text;
            room = data;
            renderAll();
        } catch (err) {
            setSync(false);
            console.error("Sync error:", err);
        }
    }

    function showRoomMissing() {
        clearInterval(pollTimer);
        document.title = "Room not found — BarkadaSync";
        document.querySelector("main, .container.py-4").innerHTML = `
            <div class="card rounded-4 p-5 text-center">
                <h3 class="fw-bold mb-2"><i class="bi bi-emoji-frown me-2 text-primary"></i>Room not found</h3>
                <p class="text-secondary">This room code doesn't exist. It may have been typed wrong, or the room was deleted after not being opened for a long time.</p>
                <div><a class="btn btn-primary fw-semibold" href="index.html">Create or join a room</a></div>
            </div>`;
    }

    function setSync(ok) {
        const dot = $("syncDot");
        if (dot) {
            dot.classList.toggle("offline", !ok);
            dot.title = ok ? "Live sync" : "Offline — retrying";
        }
    }

    async function send(payload) {
        saving = true;
        try {
            const fd = new FormData();
            fd.append("id", ROOM_ID);
            for (const k in payload) fd.append(k, payload[k]);
            const { data, text } = await request(API, { method: "POST", body: fd });
            if (data.error) {
                toast(data.error);
                return false;
            }
            stateVersion++;
            lastRaw = text;
            room = data;
            renderAll();
            return true;
        } catch (err) {
            toast(err.message);
            return false;
        } finally {
            saving = false;
        }
    }

    function renderAll() {
        syncHeaderAndMembers();
        renderChecklist();
        renderExpenses();
    }

    /* ---------- header & member-driven controls ---------- */
    function syncHeaderAndMembers() {
        document.title = `${room.title} — BarkadaSync`;
        $("displayRoomTitle").textContent = room.title;
        $("displayRoomCode").textContent = `#${room.id.toUpperCase()}`;
        saveRecent(room.id, room.title);
        renderMemberBadges();

        const sig = room.members.join("|");
        if (sig === lastMembersSig) return;
        const firstBuild = lastMembersSig === null;
        lastMembersSig = sig;

        const assignee = $("itemAssignee");
        const paidBy = $("expensePaidBy");
        const prevAssignee = assignee.value;
        const prevPaid = paidBy.value;
        const unchecked = new Set(qa(".split-member-checkbox").filter((c) => !c.checked).map((c) => c.value));

        assignee.innerHTML =
            `<option value="Anyone">Anyone</option>` + room.members.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
        paidBy.innerHTML = room.members.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join("");

        $("splitCheckboxesContainer").innerHTML = room.members
            .map(
                (m, i) => `<div class="form-check">
                    <input class="form-check-input split-member-checkbox" type="checkbox" value="${esc(m)}" id="chk_member_${i}" ${!firstBuild && unchecked.has(m) ? "" : "checked"}>
                    <label class="form-check-label small" for="chk_member_${i}">${esc(m)}</label>
                </div>`
            )
            .join("");

        if (room.members.includes(prevAssignee)) assignee.value = prevAssignee;
        if (room.members.includes(prevPaid)) paidBy.value = prevPaid;
    }

    /* ---------- member badges: shows how many assigned items each person finished ---------- */
    function renderMemberBadges() {
        $("memberBadgesContainer").innerHTML = room.members
            .map((m) => {
                const mine = (room.checklist || []).filter((i) => i.assignee === m);
                const done = mine.filter((i) => i.checked).length;
                const prog = mine.length ? ` <span class="${done === mine.length ? "text-primary" : "text-secondary"}">${done}/${mine.length}</span>` : "";
                const x = room.members.length > 1
                    ? ` <button type="button" class="member-x" title="Remove ${esc(m)}" aria-label="Remove ${esc(m)}" data-act="remove-member" data-member="${esc(m)}"><i class="bi bi-x"></i></button>`
                    : "";
                return `<span class="badge member-badge rounded-pill px-3 py-2" title="Items assigned to ${esc(m)}"><i class="bi bi-person-fill me-1"></i>${esc(m)}${prog}${x}</span>`;
            })
            .join("");
    }

    /* ---------- checklist ---------- */
    function renderChecklist() {
        const list = $("checklistContainer");
        const all = room.checklist || [];
        const done = all.filter((i) => i.checked).length;

        const items = all.filter((i) => {
            if (searchTerm && !i.text.toLowerCase().includes(searchTerm)) return false;
            if (activeFilter === "All") return true;
            if (activeFilter === "Unchecked") return !i.checked;
            return (i.category || "Essentials") === activeFilter;
        });

        const spentOn = {};
        (room.expenses || []).forEach((e) => {
            if (e.item_id) spentOn[e.item_id] = (spentOn[e.item_id] || 0) + toCents(e.amount);
        });

        if (!items.length) {
            list.innerHTML = `<li class="list-group-item text-center text-secondary border-0 py-4">${all.length ? "No items in this view." : "Nothing here yet. Add what the barkada needs to bring above 👆"}</li>`;
        } else {
            list.innerHTML = items
                .map(
                    (item) => `<li class="list-group-item checklist-item d-flex justify-content-between align-items-center ${item.checked ? "completed" : ""}">
                    <div class="form-check d-flex flex-wrap align-items-center gap-2 mb-0">
                        <input class="form-check-input mt-0 item-check" type="checkbox" data-id="${esc(item.id)}" ${item.checked ? "checked" : ""}>
                        <span class="badge bg-primary-subtle text-primary fw-semibold">${Number(item.qty) || 1}x</span>
                        <span class="item-label fw-medium">${esc(item.text)}</span>
                        <span class="badge cat-badge">${esc(item.category || "Essentials")}</span>
                        <span class="badge assignee-badge"><i class="bi bi-person me-1"></i>${esc(item.assignee || "Anyone")}</span>
                        ${spentOn[item.id] ? `<span class="badge cat-badge"><i class="bi bi-cash-coin me-1"></i>${peso(spentOn[item.id])}</span>` : ""}
                    </div>
                    <div class="d-flex align-items-center gap-1 flex-shrink-0">
                        ${spentOn[item.id] ? "" : `<button type="button" class="btn btn-sm text-primary" title="Log expense for this item" data-act="log-expense" data-id="${esc(item.id)}"><i class="bi bi-cash-coin"></i></button>`}
                        <button type="button" class="btn btn-sm text-secondary" title="Edit item" data-act="edit-item" data-id="${esc(item.id)}"><i class="bi bi-pencil"></i></button>
                        <button type="button" class="btn btn-sm text-danger" title="Delete item" data-act="delete-item" data-id="${esc(item.id)}"><i class="bi bi-trash"></i></button>
                    </div>
                </li>`
                )
                .join("");
        }

        const pct = all.length ? Math.round((done / all.length) * 100) : 0;
        $("progressBar").style.width = `${pct}%`;
        $("progressText").textContent = `${pct}% (${done}/${all.length})`;
    }

    function editItem(id) {
        const item = room.checklist.find((i) => i.id === id);
        if (!item) return;
        const text = prompt("Edit item name:", item.text);
        if (text === null || !text.trim()) return;
        const qty = prompt("Edit quantity:", item.qty || 1);
        if (qty === null || !(parseInt(qty, 10) >= 1)) return;
        send({ action: "edit_item", item_id: id, text: text.trim(), qty: parseInt(qty, 10) });
    }

    /* ---------- full text summary (for Copy Summary) ---------- */
    function buildSummary() {
        const expenses = room.expenses || [];
        const payments = room.payments || [];
        const checklist = room.checklist || [];
        const total = expenses.reduce((sum, e) => sum + toCents(e.amount), 0);
        const L = [];

        L.push(`BarkadaSync — ${room.title} (#${room.id.toUpperCase()})`);
        L.push(`Members (${room.members.length}): ${room.members.join(", ")}`);
        L.push("");

        L.push(`EXPENSES — Total ${peso(total)}`);
        if (!expenses.length) L.push("• No expenses yet");
        expenses.forEach((e, k) => {
            const shares = splitShares(e, k);
            const debts = shares.filter((x) => x.person !== e.paid_by);
            L.push(`• ${e.title}: ${peso(toCents(e.amount))} — paid by ${e.paid_by}, split ${shares.length}`);
            if (debts.length) L.push(`   owes ${e.paid_by}: ${debts.map((x) => `${x.person} ${peso(x.cents)}`).join(", ")}`);
        });
        L.push("");

        L.push("WHO OWES WHO (before payments)");
        if (!latestOwes.length) L.push("• Nobody owes anyone");
        latestOwes.forEach((o) => L.push(`• ${o.from} owes ${o.to}: ${peso(o.cents)}`));
        L.push("");

        L.push("PER PERSON (paid / share)");
        room.members.forEach((m) => L.push(`• ${m}: paid ${peso(latestPaid[m] || 0)} / share ${peso(latestShare[m] || 0)}`));
        L.push("");

        if (payments.length) {
            L.push("PAYMENTS MADE");
            payments.forEach((p) => L.push(`✓ ${p.from} paid ${p.to}: ${peso(toCents(p.amount))}`));
            L.push("");
        }

        L.push("STILL TO PAY");
        if (!latestSettlements.length) L.push("Everyone is settled up!");
        latestSettlements.forEach((x) => L.push(`• ${x.from} pays ${x.to}: ${peso(x.cents)}`));

        if (checklist.length) {
            const done = checklist.filter((i) => i.checked);
            const todo = checklist.filter((i) => !i.checked);
            L.push("");
            L.push(`CHECKLIST — ${done.length}/${checklist.length} done`);
            done.forEach((i) => L.push(`✓ ${i.qty}x ${i.text} (${i.assignee || "Anyone"})`));
            todo.forEach((i) => L.push(`☐ ${i.qty}x ${i.text} (${i.assignee || "Anyone"})`));
        }
        return L.join("\n");
    }

    /* ---------- checklist -> bill splitter link ---------- */
    function setLinkedItem(item) {
        linkedItemId = item ? item.id : null;
        $("linkedItemNote").classList.toggle("d-none", !item);
        $("linkedItemName").textContent = item ? item.text : "";
    }

    function logExpenseFromItem(id) {
        const item = room.checklist.find((i) => i.id === id);
        if (!item) return;
        setLinkedItem(item);
        $("expenseTitle").value = item.text;
        if (room.members.includes(item.assignee)) $("expensePaidBy").value = item.assignee;
        bootstrap.Tab.getOrCreateInstance($("splitter-tab")).show();
        $("expenseAmount").focus();
    }

    /* ---------- equal & fair split: leftover cents rotate between expenses so nobody always pays extra ---------- */
    function splitShares(exp, k) {
        const cents = toCents(exp.amount);
        const people = exp.split_between || [];
        const n = people.length || 1;
        const base = Math.floor(cents / n);
        const extra = cents - base * n;
        return people.map((p, idx) => ({ person: p, cents: base + ((idx + k) % n < extra ? 1 : 0) }));
    }

    function owesText(exp, shares) {
        const debts = shares.filter((x) => x.person !== exp.paid_by);
        if (!debts.length) return "No one owes anything";
        return `Owes ${esc(exp.paid_by)}: ` + debts.map((x) => `${esc(x.person)} ${peso(x.cents)}`).join(" • ");
    }

    /* ---------- expenses, balances, settlements ---------- */
    function renderExpenses() {
        const expenses = room.expenses || [];
        const payments = room.payments || [];
        const members = room.members || [];

        const balances = {};
        const paid = {};
        const share = {};
        const sent = {};
        const received = {};
        const owe = {}; // owe[a][b] = what a owes b from expenses
        members.forEach((m) => { balances[m] = 0; paid[m] = 0; share[m] = 0; sent[m] = 0; received[m] = 0; owe[m] = {}; });
        let total = 0;

        $("expenseList").innerHTML = expenses.length
            ? ""
            : `<p class="text-secondary small text-center py-3 mb-0">No expenses logged yet.</p>`;

        expenses.forEach((exp, k) => {
            const cents = toCents(exp.amount);
            total += cents;
            const people = exp.split_between || [];
            const shares = splitShares(exp, k);

            if (balances[exp.paid_by] !== undefined) {
                balances[exp.paid_by] += cents;
                paid[exp.paid_by] += cents;
            }
            shares.forEach((x) => {
                if (balances[x.person] !== undefined) {
                    balances[x.person] -= x.cents;
                    share[x.person] += x.cents;
                    if (x.person !== exp.paid_by && owe[x.person] && balances[exp.paid_by] !== undefined) {
                        owe[x.person][exp.paid_by] = (owe[x.person][exp.paid_by] || 0) + x.cents;
                    }
                }
            });

            const div = document.createElement("div");
            div.className = "expense-card d-flex justify-content-between align-items-center gap-2";
            div.innerHTML = `
                <div class="min-w-0">
                    <div class="fw-bold">${esc(exp.title)}</div>
                    <small class="text-secondary">Paid by <strong class="text-body">${esc(exp.paid_by)}</strong> • Split (${people.length}): ${people.map(esc).join(", ")}</small>
                    <div class="small text-secondary">${owesText(exp, shares)}</div>
                    ${exp.item ? `<div><span class="badge cat-badge mt-1"><i class="bi bi-link-45deg me-1"></i>${esc(exp.item)}</span></div>` : ""}
                </div>
                <div class="d-flex align-items-center gap-1 flex-shrink-0">
                    <span class="fw-bold text-primary me-1">${peso(cents)}</span>
                    <button type="button" class="btn btn-sm text-secondary p-1" title="Edit expense" data-act="edit-exp" data-id="${esc(exp.id)}"><i class="bi bi-pencil"></i></button>
                    <button type="button" class="btn btn-sm text-danger p-1" title="Delete expense" data-act="delete-exp" data-id="${esc(exp.id)}"><i class="bi bi-x-lg"></i></button>
                </div>`;
            $("expenseList").appendChild(div);
        });

        const payWrap = $("paymentsHistoryWrap");
        const payList = $("paymentsList");
        payList.innerHTML = "";
        payWrap.classList.toggle("d-none", payments.length === 0);
        payments.forEach((pay) => {
            const c = toCents(pay.amount);
            if (balances[pay.from] !== undefined) { balances[pay.from] += c; sent[pay.from] += c; }
            if (balances[pay.to] !== undefined) { balances[pay.to] -= c; received[pay.to] += c; }

            const row = document.createElement("div");
            row.className = "payment-row d-flex justify-content-between align-items-center small";
            row.innerHTML = `
                <span><i class="bi bi-check-circle-fill text-primary me-1"></i><strong>${esc(pay.from)}</strong> paid <strong>${esc(pay.to)}</strong> ${peso(c)}</span>
                <button type="button" class="btn btn-sm text-danger p-0" title="Undo payment" data-act="undo-pay" data-id="${esc(pay.id)}"><i class="bi bi-arrow-counterclockwise"></i></button>`;
            payList.appendChild(row);
        });

        $("totalSpendBadge").textContent = peso(total);
        latestPaid = paid;
        latestShare = share;
        latestOwes = [];
        members.forEach((a, i) => {
            members.slice(i + 1).forEach((b) => {
                const net = (owe[a][b] || 0) - (owe[b][a] || 0);
                if (net > 0) latestOwes.push({ from: a, to: b, cents: net });
                if (net < 0) latestOwes.push({ from: b, to: a, cents: -net });
            });
        });
        renderOwes();
        renderBalances(balances, paid, share, sent, received);
        renderSettlements(balances);
    }

    function renderOwes() {
        $("owesContainer").innerHTML = latestOwes.length
            ? latestOwes
                .map((o) => `<div class="small d-flex justify-content-between"><span><strong>${esc(o.from)}</strong> owes <strong>${esc(o.to)}</strong></span><span class="text-danger fw-semibold">${peso(o.cents)}</span></div>`)
                .join("")
            : `<p class="text-secondary small mb-0">Nobody owes anyone yet.</p>`;
    }

    function renderBalances(balances, paid, share, sent, received) {
        $("balancesContainer").innerHTML = Object.entries(balances)
            .map(([name, c]) => {
                const cls = c > 0 ? "text-primary" : c < 0 ? "text-danger" : "text-secondary";
                const label = c > 0 ? `gets back ${peso(c)}` : c < 0 ? `owes ${peso(-c)}` : "settled";
                return `<div class="small">
                    <div class="d-flex justify-content-between"><span class="fw-semibold">${esc(name)}</span><span class="${cls}">${label}</span></div>
                    <div class="text-secondary" style="font-size: .75rem;">paid ${peso(paid[name] || 0)} • share ${peso(share[name] || 0)}${sent[name] ? ` • sent ${peso(sent[name])}` : ""}${received[name] ? ` • received ${peso(received[name])}` : ""}</div>
                </div>`;
            })
            .join("");
    }

    function renderSettlements(balances) {
        const box = $("settlementContainer");
        box.innerHTML = "";
        latestSettlements = [];

        const debtors = [];
        const creditors = [];
        for (const [person, c] of Object.entries(balances)) {
            if (c < 0) debtors.push({ person, c: -c });
            if (c > 0) creditors.push({ person, c });
        }
        debtors.sort((a, b) => b.c - a.c);
        creditors.sort((a, b) => b.c - a.c);

        let i = 0, j = 0;
        while (i < debtors.length && j < creditors.length) {
            const pay = Math.min(debtors[i].c, creditors[j].c);
            latestSettlements.push({ from: debtors[i].person, to: creditors[j].person, cents: pay });
            debtors[i].c -= pay;
            creditors[j].c -= pay;
            if (debtors[i].c === 0) i++;
            if (creditors[j].c === 0) j++;
        }

        if (!latestSettlements.length) {
            box.innerHTML = `<div class="alert alert-success rounded-3 mb-0 small"><i class="bi bi-check-circle me-1"></i> Everyone is settled up!</div>`;
            return;
        }

        latestSettlements.forEach((s) => {
            const row = document.createElement("div");
            row.className = "settlement-badge d-flex justify-content-between align-items-center gap-2";
            row.innerHTML = `
                <div>
                    <div class="small"><strong>${esc(s.from)}</strong> pays <strong>${esc(s.to)}</strong></div>
                    <div class="fw-bold fs-5">${peso(s.cents)}</div>
                </div>
                <button type="button" class="btn btn-sm btn-primary fw-semibold text-nowrap" data-act="mark-paid"
                    data-from="${esc(s.from)}" data-to="${esc(s.to)}" data-cents="${s.cents}">Mark Paid</button>`;
            box.appendChild(row);
        });
    }

    function editExpense(id) {
        const exp = room.expenses.find((e) => e.id === id);
        if (!exp) return;
        const title = prompt("Edit expense title:", exp.title);
        if (title === null || !title.trim()) return;
        const amount = prompt("Edit amount (₱):", exp.amount);
        if (amount === null) return;
        if (!(parseNum(amount) > 0)) return toast("Enter a valid amount.");
        const changed = toCents(parseNum(amount)) !== toCents(exp.amount);
        if (changed && (room.payments || []).length && !confirm("Changing the amount will reset recorded payments. Continue?")) return;
        send({ action: "edit_expense", expense_id: id, title: title.trim(), amount: parseNum(amount) });
    }

    /* ---------- boot ---------- */
    document.addEventListener("DOMContentLoaded", () => {
        if ($("createRoomForm")) initHome();
        else if ($("roomTabs")) initRoom();
    });
})();