// アプリのプロセスに --require で読み込ませ、外部への接続を止める。
// MOCK_PATHS の接続先は模擬サーバーへ振り替え、それ以外の外部宛ては接続の時点で失敗させる。
/* eslint-disable @typescript-eslint/no-require-imports -- --require は CommonJS だけを読み込む */
const net = require("node:net");

const MOCK_PATHS = {
  "express.heartrails.com": "/heartrails",
  "generativelanguage.googleapis.com": "/gemini",
  "challenges.cloudflare.com": "/turnstile",
};
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const mockPath = MOCK_PATHS[url.hostname];
  if (!mockPath) return realFetch(input, init);
  return realFetch(`${process.env.MOCK_URL}${mockPath}${url.search}`, init);
};

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect() は引数を配列にまとめてから渡す
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const isPort = typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first));
  const options = isPort ? { host: second } : first;
  const host = typeof options?.host === "string" ? options.host : "localhost";
  if (!options?.path && !LOCAL_HOSTS.has(host)) {
    process.nextTick(() => this.destroy(new Error(`E2E では外部に接続できません: ${host}`)));
    return this;
  }
  return realConnect.apply(this, args);
};
