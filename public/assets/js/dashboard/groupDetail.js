// One group: name and description, who is in it, adding people, the invite
// link, two settings, and leaving.

import {
  el, mount, button, card, pageHeader, errorState, skeletonLines, toast, withBusy, confirmDialog,
  textField, textareaField, switchRow, dataTable, banner, inputCopy, runSafe, safetyResult, fmtDateTime,
} from '../shared/ui.js';
import { api, conn, errorMessage } from './api.js';
import { openWorkspace, withConnection, loadSafety, usageFrom, parseNumbers } from './workspace.js';
import { roleBadge } from './groups.js';

const bareJid = (j) => String(j || '').replace(/:\d+(?=@)/, '');
const numberOf = (j) => String(j || '').split('@')[0].split(':')[0];

export async function renderGroupDetail(groupId) {
  const ws = await openWorkspace('groups');
  const back = { href: withConnection('/groups', ws.name || ''), label: 'Groups' };
  if (ws.blocker) return { node: el('div', null, pageHeader({ title: 'Group', back }), card({ body: ws.blocker })), title: 'Group' };
  const name = ws.name;
  const gpath = (suffix) => conn(name, `/groups/${encodeURIComponent(groupId)}${suffix || ''}`);
  let destroyed = false;
  const root = el('div', null, pageHeader({ title: 'Group', back }), skeletonLines(6));

  async function load() {
    let meta;
    try { meta = (await api.get(gpath())).group; }
    catch (e) {
      const refused = e && e.data && e.data.rule;
      mount(root, pageHeader({ title: 'Group', back }), refused ? safetyResult({ kind: 'refused', message: e.message, retrySeconds: e.data.retryAfterSeconds || 0 }) : errorState(errorMessage(e), load));
      return;
    }
    if (destroyed) return;
    paint(meta);
  }

  function myRole(meta) {
    const u = ws.row && ws.row.user;
    const mine = new Set([u && u.id, u && u.lid].filter(Boolean).map((j) => numberOf(bareJid(j))));
    const p = (meta.participants || []).find((x) => [x.id, x.lid, x.phoneNumber].filter(Boolean).some((j) => mine.has(numberOf(bareJid(j)))));
    return p ? (p.admin || 'member') : 'unknown';
  }

  function paint(meta) {
    const role = myRole(meta);
    const isAdmin = role === 'admin' || role === 'superadmin';
    const blockedNote = role === 'member' ? el('p', { class: 'fine-print', text: 'Only group admins can change this. This number is a member.' }) : null;
    const usage = el('div', { class: 'stack-sm' });
    const fillUsage = async () => { const s = await loadSafety(name); if (!destroyed) mount(usage, usageFrom(s, 'participantsAddedPerDay', 'People added today'), usageFrom(s, 'participantsRemovedPerDay', 'People removed today'), usageFrom(s, 'lookupsPerDay', 'Lookups today')); };

    // --- name and description ---
    const subj = textField({ label: 'Group name', value: meta.subject || '', maxlength: 100 });
    const desc = textareaField({ label: 'Description', value: meta.desc || '', rows: 4 });
    const saveSubj = button('Save name', { kind: 'primary', disabled: role === 'member' });
    const saveDesc = button('Save description', { kind: 'primary', disabled: role === 'member' });
    saveSubj.addEventListener('click', () => withBusy(saveSubj, async () => {
      const v = subj.input.value.trim();
      if (!v) { subj.setError('Enter a group name.'); return; }
      try { await api.put(gpath('/subject'), { subject: v }); toast('Group name saved.'); } catch (e) { toast(errorMessage(e), 'error'); }
    }));
    saveDesc.addEventListener('click', () => withBusy(saveDesc, async () => {
      try { await api.put(gpath('/description'), { description: desc.input.value.trim() }); toast('Description saved.'); } catch (e) { toast(errorMessage(e), 'error'); }
    }));

    // --- settings ---
    const send = switchRow({ title: 'Only admins can send messages', help: 'Members can read but not write.', checked: !!meta.announce });
    const edit = switchRow({ title: 'Only admins can edit group info', help: 'Name, picture and description.', checked: !!meta.restrict });
    const wire = (sw, on, off) => {
      sw.input.disabled = role === 'member';
      sw.input.addEventListener('change', async () => {
        const want = sw.input.checked;
        try { await api.put(gpath('/settings'), { setting: want ? on : off }); toast('Group setting saved.'); }
        catch (e) { sw.input.checked = !want; toast(errorMessage(e), 'error'); }
      });
    };
    wire(send, 'announcement', 'not_announcement');
    wire(edit, 'locked', 'unlocked');

    // --- participants ---
    const result = el('div');
    async function change(p, action, title, message, danger) {
      const ok = await confirmDialog({ title, message, confirmLabel: title.replace('?', ''), danger });
      if (!ok) return;
      const o = await runSafe(() => api.post(gpath('/participants'), { participants: [p.phoneNumber || p.id], action }));
      mount(result, safetyResult(o));
      fillUsage();
      if (o.kind === 'sent') load();
    }
    const label = (p) => (p.phoneNumber ? numberOf(p.phoneNumber) : (String(p.id).endsWith('@lid') ? 'Number hidden by WhatsApp' : numberOf(p.id)));
    const table = dataTable([
      { key: 'who', label: 'Member', render: (p) => label(p) },
      { key: 'role', label: 'Role', render: (p) => roleBadge(p.admin || 'member') },
      { key: 'act', label: 'Actions', render: (p) => {
        const c = el('div', { class: 'cluster' });
        if (!isAdmin && role !== 'unknown') return c;
        if (p.admin === 'superadmin') return el('span', { class: 'fine-print', text: 'Owner' });
        if (p.admin) c.append(button('Demote', { kind: 'secondary', small: true, icon: 'arrow-down', onClick: () => change(p, 'demote', 'Demote this admin?', `${label(p)} will no longer be an admin.`) }));
        else c.append(button('Promote', { kind: 'secondary', small: true, icon: 'arrow-up', onClick: () => change(p, 'promote', 'Make this member an admin?', `${label(p)} will be able to change the group and its members.`) }));
        c.append(button('Remove', { kind: 'secondary', small: true, icon: 'trash', onClick: () => change(p, 'remove', 'Remove this member?', `${label(p)} will be removed from the group.`, true) }));
        return c;
      } },
    ], meta.participants || []);

    // --- add people ---
    const add = textareaField({ label: 'Numbers to add', rows: 4, placeholder: '254700000001\n254700000002', help: 'One number per line, with the country code, digits only.' });
    const addBtn = button('Add to group', { kind: 'primary', icon: 'user-plus', disabled: role === 'member' });
    addBtn.addEventListener('click', async () => {
      const { list, bad } = parseNumbers(add.input.value);
      if (bad.length) { add.setError(`These are not valid numbers: ${bad.slice(0, 3).join(', ')}`); return; }
      if (!list.length) { add.setError('Add at least one number.'); return; }
      const ok = await confirmDialog({ title: 'Add these people?', message: `${list.length} ${list.length === 1 ? 'person' : 'people'} will be added. Adding many people quickly is a common reason for bans.`, confirmLabel: 'Add' });
      if (!ok) return;
      await withBusy(addBtn, async () => {
        const o = await runSafe(() => api.post(gpath('/participants'), { participants: list, action: 'add' }));
        mount(result, safetyResult(o));
        fillUsage();
        if (o.kind === 'sent') { add.input.value = ''; load(); }
      });
    });

    // --- invite link ---
    const inviteZone = el('div', { class: 'stack-sm' });
    const getInvite = button('Show invite link', { kind: 'secondary', icon: 'link', disabled: role === 'member' });
    getInvite.addEventListener('click', () => withBusy(getInvite, async () => {
      try { const d = await api.get(gpath('/invite')); mount(inviteZone, inputCopy({ label: 'Invite link', value: d.inviteLink })); }
      catch (e) { toast(errorMessage(e), 'error'); }
    }));
    const revoke = button('Revoke link', { kind: 'secondary', icon: 'x', disabled: role === 'member' });
    revoke.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Revoke the invite link?', message: 'The current link stops working. Anyone who has it can no longer join with it.', confirmLabel: 'Revoke link', danger: true });
      if (!ok) return;
      await withBusy(revoke, async () => { try { await api.del(gpath('/invite')); mount(inviteZone); toast('Invite link revoked. Show the link again to get a new one.'); } catch (e) { toast(errorMessage(e), 'error'); } });
    });

    // --- leave ---
    const leave = button('Leave group', { kind: 'danger', icon: 'log-out' });
    leave.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Leave this group?', message: 'This number leaves the group. To come back, an admin has to add it again.', confirmLabel: 'Leave group', danger: true, typeToConfirm: meta.subject || 'leave' });
      if (!ok) return;
      await withBusy(leave, async () => { try { await api.del(gpath('/leave')); toast('You left the group.'); window.location.hash = withConnection('/groups', name); } catch (e) { toast(errorMessage(e), 'error'); } });
    });

    mount(root,
      pageHeader({ title: meta.subject || 'Group', sub: `${(meta.participants || []).length} members${meta.creation ? `, created ${fmtDateTime(meta.creation * 1000)}` : ''}`, back }),
      el('div', { class: 'cluster detail-chips' }, roleBadge(role === 'unknown' ? 'member' : role)),
      el('div', { class: 'stack-lg' },
        card({ title: 'Name and description', body: el('div', { class: 'stack' }, subj.field, saveSubj, desc.field, saveDesc, blockedNote) }),
        card({ title: 'Who can do what', body: el('div', { class: 'switch-list' }, send.row, edit.row) }),
        result,
        card({ title: 'Members', body: table }),
        card({ title: 'Add people', sub: 'Counted by the safety engine.', body: el('div', { class: 'stack' },
          banner('warning', 'Add people slowly', 'Adding many people quickly causes bans. Add only people who expect it, a few at a time. The daily limit below cannot be raised.'),
          add.field, usage, addBtn) }),
        card({ title: 'Invite link', body: el('div', { class: 'stack' }, inviteZone, el('div', { class: 'cluster' }, getInvite, revoke)) }),
        card({ title: 'Leave group', sub: 'This number stops being a member.', body: leave })));
    fillUsage();
  }

  load();
  return { node: root, title: 'Group', destroy: () => { destroyed = true; } };
}
