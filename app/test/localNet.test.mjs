import assert from 'node:assert/strict';
import test from 'node:test';
import { reachesLocal } from '../src/main/localNet.ts';

const names = { 'router.example.com': ['192.168.1.1'], 'mixed.example.com': ['93.184.215.14', '::ffff:10.0.0.5'], 'example.com': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'] };
const lookup = async (host) => names[host] ?? Promise.reject(new Error('not found'));

test('addresses on this PC or the local network are blocked', async () => {
  for (const u of ['http://localhost:3000', 'http://app.localhost', 'http://localhost./', 'http://printer/', 'http://nas.local/', 'http://127.0.0.1', 'http://2130706433/', 'http://0x7f.1/', 'http://10.1.2.3', 'http://172.20.0.1', 'http://192.168.1.1', 'http://100.100.1.1', 'http://169.254.1.1', 'http://[::1]/', 'http://[::]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://[::ffff:192.168.1.1]/', 'ws://192.168.1.1/', 'http://router.example.com/', 'http://mixed.example.com/', 'file:///C:/secret.txt', 'not a url']) assert.equal(await reachesLocal(u, lookup), true, u);
});

test('public addresses are allowed', async () => {
  for (const u of ['https://example.com/', 'http://172.32.0.1', 'http://8.8.8.8', 'https://[2606:4700::1111]/', 'https://unknown.example.com/', 'blob:https://example.com/1', 'data:text/plain,hi']) assert.equal(await reachesLocal(u, lookup), false, u);
});
