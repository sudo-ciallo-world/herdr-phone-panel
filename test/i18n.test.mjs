import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { pageLanguage } from '../src/server.mjs';

test('page language follows the setting, then the browser', () => {
  assert.equal(pageLanguage('zh', 'en-US'), 'zh');
  assert.equal(pageLanguage('en', 'zh-CN'), 'en');
  assert.equal(pageLanguage('auto', 'zh-CN,zh;q=0.9'), 'zh');
  assert.equal(pageLanguage('auto', 'de-DE,de;q=0.9'), 'en');
});

const context = {
  Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }, document: { documentElement: {} },
  MutationObserver: class { observe() {} }, confirm: () => {}, alert: () => {},
};
context.window = context;
vm.runInNewContext(fs.readFileSync(new URL('../public/i18n-en.js', import.meta.url), 'utf8'), context);
const t = context.panelTranslate;

test('fixed texts, texts with values and joined texts are translated', () => {
  assert.equal(t('运行中'), 'Running');
  assert.equal(t(' 12 秒前更新 '), ' Updated 12 s ago ');
  assert.equal(t('3 个工作区 · 8 个 Agent'), '3 workspaces · 8 agents');
  assert.equal(t('本机 · 已连接'), 'This PC · Connected');
  assert.equal(t('主任务 7（子 1） · 1 待处理 · 2 运行中'), '7 main (1 sub) · 1 waiting · 2 running');
  assert.equal(t('发送失败（timeout）· 未重试'), 'Sending failed (timeout) · not retried');
});

test('unknown text stays as it is', () => {
  assert.equal(t('修复购物车总价'), '修复购物车总价');
  assert.equal(t('plain'), 'plain');
});
