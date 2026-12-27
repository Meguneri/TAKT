import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const markup = read('templates/messenger.html').match(/<dialog class="group-dialog"[\s\S]*?<\/dialog>/)[0];
const css = read('static/css/messenger.css');

test('group policy fits phone and desktop, respects the active role and handles approval', async t => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const [width, theme] of [[320, 'dark'], [390, 'light'], [1300, 'dark']]) {
    await t.test(String(width), async () => {
      const page = await browser.newPage({
        hasTouch: width < 600, reducedMotion: 'reduce', viewport: {width, height: 700},
      });
      page.setDefaultTimeout(2500);
      await page.setContent('<!doctype html><html data-theme="' + theme + '" data-theme-variant="aurora"><style>' +
        css + '</style><body>' + markup + '</body></html>');
      for (const script of ['group-members', 'group-moderation']) {
        await page.addScriptTag({content:read('static/js/' + script + '.js')});
      }
      await page.evaluate(async () => {
        const make = (tag, style='', text='') => {
          const node = document.createElement(tag);
          node.className = style;
          node.textContent = text;
          return node;
        };
        const dialog = document.querySelector('[data-group-dialog]');
        const policy = {owner_id: 1, approval_required: true, history: 'full'};
        const member = (id, role) => ({id, role, username:'long_name_' + 'u'.repeat(22) + id,
          display_name: 'ОченьДлинноеИмяУчастникаБезПробелов' + id});
        const payload = window.membersPayload = {
          chat: {title:'ПланВыходных'.repeat(6), id:8}, current_role:'admin', group_policy:policy,
          members:[member(1, 'admin'), member(2, 'member')],
        };
        const requests = [{...member(3, 'member'), user_id:3, id:42}];
        window.mutations = [];
        window.epoch = 1;
        window.allowTransfer = false;
        const requestJson = async (path, options) => {
          if (!options) return path.endsWith('/moderation') ? {requests, reports:[], invites:[
            {token:'test',url:'/#invite=test',expires_at:'2099-04-11T01:00:00Z'}
          ]} : payload;
          const body = JSON.parse(options.body || '{}');
          window.mutations.push({path, ...body});
          if (path.endsWith('group-policy')) Object.assign(policy, body);
          if (path.endsWith('/members/2')) payload.members[1].role = body.role;
          if (path.endsWith('/transfer')) { policy.owner_id=2; payload.members[1].role='admin'; }
          if (path.endsWith('/requests/42')) {
            requests.length = 0;
            if (body.action === 'approve') payload.members.push(member(3, 'member'));
            return {ok:true};
          }
          return payload;
        };
        const shared = {
          app: document, groupModeration: document.querySelector('[data-group-moderation]'),
          requestJson, make, makeAvatar: style => make('div',style,'А'), tr: ru => ru,
          getLocale: () => 'ru', showToast() {}, formatTime: () => '12:45',
        };
        const moderation = window.TaktGroupModeration({...shared, getGroupContext: () => ui.getOpenGroupContext()});
        const ui = window.groups = window.TaktGroupMembers({...shared, groupDialog: dialog,
          memberList:document.querySelector('[data-member-list]'), memberAddForm:document.querySelector('[data-member-add-form]'),
          getChatId: () => 8, getUserId: () => 1, getSessionGeneration: () => 1, getNavigationEpoch: () => window.epoch,
          openAppDialog: d => d.showModal(), closeFloatingMenus() {}, loadGroupModeration:moderation.loadGroupModeration,
          resetGroupModeration: moderation.resetGroupModeration,
          loadState:async () => {}, requestAppConfirmation:async () => window.allowTransfer,
        });
        dialog.addEventListener('click',event => {
          const button=event.target.closest('[data-member-action]');
          if (button) void ui.updateMember(button);
        });
        ui.bindGroupMembers();
        await ui.openGroup();
      });
      const action = name => page.locator('[data-member-action="'+name+'"]').first();
      assert.equal(await page.locator('[data-group-policy]').isVisible(), true);
      assert.equal(await page.locator('[data-invite-action="copy"]').isVisible(), true);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.group-shell, #group-title, .join-request, .invite-item')]
        .every(el => el.scrollWidth <= el.clientWidth + 1)), true);
      await page.locator('[data-group-policy] summary').click();
      await page.locator('[data-group-history]').uncheck();
      await action('approve').click();
      await page.waitForFunction(() => document.querySelectorAll('[data-member-list] .member-row').length === 3);
      await action('options').click();
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.group-shell, .member-row, .member-add, .group-actions, [data-group-policy]')]
        .every(el => el.scrollWidth <= el.clientWidth + 1)), true);
      await page.locator('[data-member-role="restricted"]').first().click();
      await page.getByText(/только чтение/i).first().waitFor();
      await action('options').click();
      await page.locator('[data-member-role="member"]').first().click();
      await action('options').click();
      await action('transfer').click();
      assert.equal(await page.evaluate(() => window.mutations.some(m => m.path.endsWith('transfer'))), false);
      await page.evaluate(() => { window.allowTransfer=true; });
      await action('transfer').click();
      assert.deepEqual(await page.evaluate(() => window.mutations), [
        {path:'/api/chats/8/group-policy', history:'from_join'},
        {path:'/api/chats/8/requests/42', action:'approve'},
        {path:'/api/chats/8/members/2', role:'restricted'},
        {path:'/api/chats/8/members/2', role:'member'},
        {path:'/api/chats/8/transfer', user_id:2},
      ]);
      assert.equal(await page.locator('[data-group-policy]').isVisible(), false);
      await page.evaluate(async () => {
        window.epoch++;
        window.membersPayload.current_role='restricted';
        await window.groups.syncGroupPolicy(8, 'resync');
      });
      assert.equal(await page.locator('[data-invite-action]').count(), 0);
      for (const selector of ['[data-member-action]', '[data-group-moderation]', '[data-member-add-form]', '[data-join-requests]']) {
        assert.equal(await page.locator(selector).first().isVisible(), false, selector);
      }
      await page.evaluate(() => window.groups.syncGroupPolicy(8, 'access-revoked'));
      assert.equal(await page.locator('[data-group-dialog]').isVisible(), false);
      await page.close();
    });
  }
});
