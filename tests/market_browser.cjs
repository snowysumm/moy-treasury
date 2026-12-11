const { testNavigation } = require('./navigation_browser.cjs');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');

const mime = new Map([['.html','text/html'], ['.css','text/css'], ['.js','text/javascript'],
  ['.json','application/json'], ['.gz','application/gzip']]);
const root = path.resolve('site');
const server = https.createServer({key: fs.readFileSync(process.env.TEST_KEY), cert: fs.readFileSync(process.env.TEST_CERT)}, (req, res) => {
  const url = new URL(req.url, 'https://127.0.0.1');
  const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  const headers = {'content-type': mime.get(path.extname(file)) ?? 'application/octet-stream'};
  if (file.endsWith('/2023.json.gz')) headers['content-encoding'] = 'gzip';
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
});

// Complete-backup restore against Chromium's real localStorage quota, with isolated data.
const stores = ['moy-workstation-v1', 'moy-workstation-backup-at', 'moy-treasury-v1', 'moy-study-v2',
  'moy-treasury-reading-mode', 'moy-screener-watch-v1', 'moy-portfolio-lab-v1'];
const journalKey = 'moy-restore-journal-v1';
function workstationState(entries, text) {
  return JSON.stringify({version: 1, rules: [], alerts: {}, reviews: {}, risk: 50, riskVol: 30, riskDraw: 20,
    journal: Array.from({length: entries}, (_, i) => ({id: 'j' + i, symbol: 'TWSE:2330', time: '2026-12-01T13:00:00.000Z',
      action: 'observe', basis: text, hypothesis: text, risk: text, invalid: text, horizon: 20,
      snapshot: {day: '2026-12-01', value: 1000, source: 'test'}}))});
}
async function storageSafety(browser, width) {
  const ctx = await browser.newContext({viewport: {width, height: 820}, isMobile: width < 500, hasTouch: width < 500});
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = 'https://127.0.0.1:' + server.address().port + '/';
  const read = () => page.evaluate(([keys, journal]) => ({
    values: Object.fromEntries(keys.map(k => [k, localStorage.getItem(k)])), journal: localStorage.getItem(journal)
  }), [stores, journalKey]);
  const fill = () => page.evaluate(() => {
    let i = 0, size = 1 << 20;
    while (size >= 1) { try { localStorage.setItem('filler-' + i, 'x'.repeat(size)); i++; } catch { size >>= 1; } }
  });
  const unfill = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('filler-'))
    .forEach(k => localStorage.removeItem(k)));
  await page.goto(base);
  const original = await page.evaluate(([keys, state]) => {
    const values = {
      'moy-workstation-v1': state, 'moy-workstation-backup-at': '2026-11-01T00:00:00.000Z',
      'moy-treasury-v1': JSON.stringify({version: 1, accounts: {
        existing: {cash: 4321, positions: [], trades: [], research: []},
        future: {cash: 0, positions: [], trades: [], research: []},
        paper: {cash: 3000, positions: [], trades: [], research: []}}}),
      'moy-study-v2': '[0,1]', 'moy-treasury-reading-mode': 'professional',
      'moy-screener-watch-v1': '["TWSE:2330"]', 'moy-portfolio-lab-v1': JSON.stringify(PortfolioPaper.fresh())
    };
    for (const k of keys) localStorage.setItem(k, values[k]);
    return values;
  }, [stores, workstationState(1, 'original')]);
  await page.reload();
  const work = page.locator('.workstation');
  await work.getByRole('heading', {name: '每日投資研究工作站'}).waitFor();
  const before = await read();
  assert.deepEqual(before, {values: original, journal: null});
  // The backup is valid and much larger than what is stored now.
  const values = {...original, 'moy-workstation-v1': workstationState(40, 'n'.repeat(3000)),
    'moy-workstation-backup-at': '2026-12-01T00:00:00.000Z', 'moy-study-v2': '[0,1,2]',
    'moy-treasury-reading-mode': 'both', 'moy-screener-watch-v1': '["TWSE:0050"]'};
  const file = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'moy-')), 'backup.json');
  fs.writeFileSync(file, JSON.stringify({version: 1, app: 'moy-workstation', values}));
  const restore = async message => {
    await work.getByRole('button', {name: '來源與備份', exact: true}).click();
    page.once('dialog', dialog => dialog.accept());
    await work.getByLabel('還原完整本機備份').setInputFiles(file);
    await work.getByText(message).waitFor();
    assert.deepEqual(await read(), before);
  };
  // 1. Full storage: the journal cannot be written, so nothing is.
  const slack = JSON.stringify(original).length + 4000;
  await page.evaluate(n => localStorage.setItem('filler-slack', 's'.repeat(n)), slack);
  await fill();
  await restore(/無法先保存原始資料.*未變更任何資料/);
  // 2. Room for the journal only: new values run out of space midway and every original is put back.
  await page.evaluate(() => localStorage.removeItem('filler-slack'));
  await restore(/還原失敗（儲存空間不足），原始資料已完整放回/);
  // 3. A restore stopped midway with no room to put the originals back: the page stops before any app script.
  await unfill();
  await page.evaluate(([keys, journal, prev]) => {
    localStorage.setItem(journal, JSON.stringify({version: 1, prev}));
    for (const k of keys) localStorage.removeItem(k);
  }, [stores, journalKey, original]);
  const pending = await read();
  await fill();
  await page.reload({waitUntil: 'commit'});
  await page.locator('#storage-safety-lock').waitFor();
  assert.equal(await page.evaluate(() => typeof MoyWorkstation + typeof PortfolioPaper), 'undefinedundefined');
  assert.deepEqual(await read(), pending);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  // 4. Once there is room, the next load puts every original back before the app reads it.
  await unfill();
  await page.reload();
  await work.locator('#storage-safety-recovered').waitFor();
  assert.deepEqual(await read(), before);
  assert.deepEqual(errors, []);
  console.log('PASS', width, 'restore quota full, quota midway with rollback, stopped restore lock, recovery on load');
  await ctx.close();
}

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({args:['--ignore-certificate-errors']});
  try {
    const budget = JSON.parse(fs.readFileSync('site/data/market/index.json'));
    const quotes = JSON.parse(fs.readFileSync('site/data/tw-quotes.json'));
    for (const width of [1280, 390]) {
      const ctx = await browser.newContext({viewport: {width, height: 820}, isMobile: width < 500, hasTouch: width < 500});
      const page = await ctx.newPage();
      const errors = [], downloads = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (/\/data\/market\/.*\.json\.gz$/.test(request.url())) downloads.push(request.url()); });
      const key = 'moy-treasury-v1';
      const privateFixture = {version: 1, accounts: {
        existing: {cash: 1234, positions: [], trades: [], research: []},
        future: {cash: 0, positions: [], trades: [], research: []},
        paper: {cash: 3000, positions: [], trades: [], research: []}
      }};
      await page.addInitScript(([key, value]) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(value));
      }, [key, privateFixture]);
      await page.clock.setFixedTime(new Date(quotes.markets.TWSE.tradeDate+'T21:30:00+08:00'));
      await page.goto('https://127.0.0.1:' + server.address().port);
      assert.equal(await page.locator('#dashboard button').count(), 9);
      assert.equal(downloads.length, 0, 'loading the dashboard must not fetch historical per-stock shards');
      await page.locator('#dashboard [data-go=portfolio]').click();
      for(const [route, heading] of [['portfolio','現有持股'],['forecast','量化預測'],['journal','研究筆記'],['performance','績效檢討']]){
        await page.locator('#workspaceRoute').selectOption(route);
        await page.locator('#view-'+route).getByRole('heading',{name:heading,exact:true}).waitFor();
      }
      await page.locator('#workspaceRoute').selectOption('strategy');
      await page.locator('#demoBT').click();
      await page.locator('#runBT').click();
      assert.ok((await page.locator('#btResult').textContent()).trim().length>0);
      await page.locator('#workspaceRoute').selectOption('performance');
      assert.ok((await page.locator('#lastBacktest').textContent()).trim().length>0);
      await page.locator('#workspaceRoute').selectOption('library');
      await page.getByRole('heading', {name:'藏書閣・資料庫總覽'}).waitFor();
      await page.locator('[data-market-history=library] table').waitFor();
      assert.match(await page.locator('[data-market-history=library]').innerText(), /重點研究 10 檔/);
      await page.locator('#workspaceRoute').selectOption('equity');
      const book = page.locator('[data-market-history=equity]');
      await book.getByLabel('股票或 ETF 代號').fill('００５０');
      await book.getByRole('img', {name:'開高低收及成交量圖'}).waitFor();
      assert.ok(downloads.length > 0 && downloads.length <= 2, 'one-month view must request at most two yearly shards');
      await book.getByLabel('期間').selectOption('60');
      await book.getByRole('img', {name:'同期累計報酬圖'}).waitFor();
      assert.ok(downloads.length <= 6);
      await book.getByLabel('股票或 ETF 代號').fill('2330');
      await book.getByLabel('與 0050 同期比較').check();
      await page.waitForFunction(() => document.querySelector('[data-market-history=equity]').textContent.includes('綠色 0050'));
      await book.getByLabel('報酬口徑').selectOption('total');
      await book.getByRole('heading', {name:'含息報酬', exact:true}).waitFor();
      await book.getByLabel('股票或 ETF 代號').fill('3034');
      await book.getByRole('button', {name:'查詢歷史行情'}).click();
      await book.getByRole('heading', {name:'每日技術指標'}).waitFor();
      await book.locator('summary').filter({hasText: /^240 日移動平均線/}).click();
      assert.match(await book.locator('details[open] .moy-commentary').last().innerText(), /平均收盤價/);
      const only = Object.keys(quotes.markets.TWSE.securities).find(code => !budget.records['TWSE:' + code]);
      await book.getByLabel('股票或 ETF 代號').fill(only);
      await book.getByRole('button', {name:'查詢歷史行情'}).click();
      await page.waitForFunction(() => document.querySelector('[data-market-history=equity] [role=status]').textContent.includes('僅有最新行情'));
      await page.locator('#workspaceRoute').selectOption('market');
      const screener = page.locator('.stock-screener');
      await screener.getByLabel('代號或名稱').fill('2330');
      await screener.getByRole('button', {name:'套用篩選'}).click();
      await screener.getByRole('heading', {name:/2330 台積電/}).waitFor();
      await screener.getByText(/本次總分使用|可用因子（未達總分門檻）/).waitFor();
      await screener.getByText('有效因子、成分或期別不同時，分數不完全可比。').waitFor();
      await screener.getByRole('button', {name:'加入本機觀察'}).click();
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('moy-screener-watch-v1'))), ['TWSE:2330']);
      await screener.getByLabel('代號或名稱').fill('2881');
      await screener.getByRole('button', {name:'套用篩選'}).click();
      await screener.getByRole('heading', {name:/2881 富邦金/}).waitFor();
      const broad = screener.locator('.screener-card').filter({has: page.getByRole('heading', {name:/^2881 富邦金$/})});
      await broad.getByText('專業數值與各項分數來源').click();
      await broad.getByText(/原始收盤（未還原）/).first().waitFor();
      await screener.getByLabel('評估框架').selectOption('etf');
      await screener.getByLabel('代號或名稱').fill('0050');
      await screener.getByRole('button', {name:'套用篩選'}).click();
      await screener.getByRole('heading', {name:/0050 /}).first().waitFor();
      assert.equal(await screener.getByText('因子公式與權重').isVisible(), false);
      assert.equal(await screener.getByText(/尚未建立同類基金分組/).isVisible(), true);
      await screener.getByRole('button', {name:'加入實驗室組合'}).first().click();
      const lab=page.locator('.portfolio-lab');
      await lab.getByRole('heading',{name:'投資組合實驗室'}).waitFor();
      await lab.getByText('目前報價的配置試算').waitFor();
      await lab.getByLabel('組合名稱').fill('瀏覽器測試組合');
      await lab.getByLabel('組合名稱').press('Tab');
      await lab.getByRole('button',{name:'執行歷史分析'}).click();
      await lab.getByText(/短期快取只有收盤資料/).waitFor();
      await lab.getByLabel('資料範圍').selectOption('research');
      await lab.getByRole('button',{name:'執行歷史分析'}).click();
      await lab.getByRole('img',{name:'累積資產（NT$）'}).waitFor();
      const original = lab.locator('details').filter({hasText:'瀏覽器測試組合 交易明細'}).first();
      await original.locator('summary').click();
      await original.locator('tbody tr').first().waitFor();
      await lab.getByRole('button',{name:'新建組合'}).click();
      await lab.getByRole('button',{name:'從本機觀察名單加入'}).click();
      await lab.getByText(/TWSE:2330 台積電/).first().waitFor();
      await lab.getByLabel('比較另一組合').selectOption({label:'瀏覽器測試組合'});
      await lab.getByRole('button',{name:'執行歷史分析'}).click();
      await lab.getByRole('img',{name:'累積資產（NT$）'}).waitFor();
      await lab.getByRole('cell',{name:'0050（瀏覽器測試組合 的同期基準）',exact:true}).waitFor();
      await lab.getByLabel('目前組合').selectOption({label:'瀏覽器測試組合'});
      await lab.getByLabel('模擬限價 NT$').fill('100');
      await lab.getByLabel('決策理由').fill('測試本機委託');
      await lab.getByRole('button',{name:'記錄模擬委託'}).click();
      await lab.getByText('等待後續交易日').waitFor();
      await lab.getByText(/尚無可核對的 0050 同期基準/).waitFor();
      const labKey='moy-portfolio-lab-v1';
      const labState=await page.evaluate(key=>localStorage.getItem(key),labKey);
      assert.ok(labState.includes('瀏覽器測試組合'));
      const exported=page.waitForEvent('download');
      await lab.getByRole('button',{name:'匯出實驗室備份'}).click();
      const backup=await exported;
      assert.equal(backup.suggestedFilename(),'moy-portfolio-lab.json');
      await lab.getByLabel('組合名稱').fill('備份前比較組合');
      await lab.getByLabel('組合名稱').press('Tab');
      page.once('dialog', dialog=>dialog.accept());
      await lab.getByLabel('匯入實驗室備份').setInputFiles(await backup.path());
      await lab.getByText('實驗室備份已還原。').waitFor();
      assert.equal(await page.evaluate(key=>localStorage.getItem(key),labKey),labState);
      await page.locator('#workspaceReading').getByRole('combobox', {name:'閱讀模式'}).selectOption('professional');
      await page.locator('#workspaceRoute').selectOption('equity');
      assert.equal(await book.locator('.moy-commentary').first().isVisible(), false);
      await page.locator('#workspaceNav [data-go=overview]').click();
      const work=page.locator('.workstation');
      await work.getByRole('heading',{name:'每日投資研究工作站'}).waitFor();
      await work.getByText('公開資料已載入；本機分析已檢查。').waitFor();
      await work.getByRole('button',{name:'市場簡報',exact:true}).click();
      await work.getByRole('heading',{name:'每日市場簡報'}).waitFor();
      assert.ok(await work.getByLabel('交易日期').locator('option').count() >= 30);
      assert.equal(await work.locator('.moy-commentary').first().isVisible(),false);
      const net=[];
      page.on('request',r=>net.push({url:r.url(),body:r.postData(),method:r.method()}));
      await work.getByRole('button',{name:'監測雷達',exact:true}).click();
      await work.getByLabel('監測標的').fill('TWSE:0050');
      await work.getByLabel('提醒門檻').fill('1');
      await work.getByRole('button',{name:'新增監測條件'}).click();
      await work.getByRole('button',{name:'前往個股研究'}).waitFor();
      await work.getByRole('button',{name:'重新檢查公開資料'}).click();
      await work.getByText('公開資料已載入；本機分析已檢查。').waitFor();
      assert.equal(await work.getByRole('button',{name:'前往個股研究'}).count(),1);
      await work.getByRole('button',{name:'前往個股研究'}).click();
      assert.match(await page.locator('#view-equity .workstation-context').innerText(),/TWSE:0050/);
      await page.locator('#workspaceNav [data-go=overview]').click();
      await work.getByText('公開資料已載入；本機分析已檢查。').waitFor();
      await work.getByRole('button',{name:'組合健康',exact:true}).click();
      await work.getByRole('heading',{name:'真實持股帳本'}).waitFor();
      await work.getByRole('heading',{name:'V0.9 模擬帳戶'}).waitFor();
      await work.getByRole('button',{name:'決策日誌',exact:true}).click();
      await work.getByLabel('決策標的').fill('TWSE:0050');
      for(const label of ['研究依據','投資假設','風險','反證條件'])
        await work.getByLabel(label,{exact:true}).fill('private-journal-e739 '+label);
      await work.getByRole('button',{name:'保存決策及當時快照'}).click();
      const workstationKey='moy-workstation-v1';
      const stateWork=await page.evaluate(k=>localStorage.getItem(k),workstationKey);
      assert.ok(JSON.parse(stateWork).journal[0].snapshot.value>0);
      assert.ok(JSON.parse(stateWork).journal[0].snapshot.indicators.ma5.value>0);
      assert.ok(net.every(r=>r.method==='GET'&&!r.body&&!/0050|private-journal-e739/.test(r.url)),JSON.stringify(net));
      await work.getByRole('button',{name:'來源與備份',exact:true}).click();
      const ready=page.waitForEvent('download');
      await work.getByRole('button',{name:'匯出完整本機備份'}).click();
      const totalBackup=await ready;
      assert.equal(totalBackup.suggestedFilename(),'moy-complete-backup.json');
      await page.evaluate(k=>localStorage.removeItem(k),workstationKey);
      page.once('dialog', dialog=>dialog.accept());
      const done=page.waitForEvent('load');
      await work.getByLabel('還原完整本機備份').setInputFiles(await totalBackup.path());
      await done;
      await work.getByRole('heading',{name:'莫伊的每日研究報告'}).waitFor();
      assert.equal(await page.evaluate(k=>localStorage.getItem(k),workstationKey),stateWork);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await page.reload();
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await ctx.setOffline(true);
      await page.reload();
      assert.equal(await page.locator('#dashboard button').count(), 9);
      assert.equal(await page.locator('#homeBrand').getByLabel('閱讀模式').inputValue(), 'professional');
      assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key), privateFixture);
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('moy-screener-watch-v1'))), ['TWSE:2330']);
      assert.equal(await page.evaluate(key=>localStorage.getItem(key),labKey),labState);
      await work.getByRole('button',{name:'決策日誌',exact:true}).click();
      await work.getByText(/TWSE:0050 · 觀察/).waitFor();
      assert.equal(await page.evaluate(k=>localStorage.getItem(k),workstationKey),stateWork);
      assert.deepEqual(errors, []);
      console.log('PASS', width, 'catalog, case normalization, lazy partitions, 0050, portfolio comparison, paper, backup, mode, workstation radar, private network, journal, complete backup, PWA');
      await ctx.close();
    }
    for (const width of [1280, 390]) await storageSafety(browser, width);
    await testNavigation(browser, 'https://127.0.0.1:' + server.address().port + '/');
    if (process.env.TEST_WEBKIT === '1') {
      const webkit = await require('playwright').webkit.launch();
      try {
        await testNavigation(webkit, 'https://127.0.0.1:' + server.address().port + '/', {mobileOnly:true});
      } finally { await webkit.close(); }
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
