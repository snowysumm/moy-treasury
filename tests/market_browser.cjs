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
      page.on('request', request => { if (request.url().endsWith('.json.gz')) downloads.push(request.url()); });
      const key = 'moy-treasury-v1';
      const privateFixture = {version: 1, accounts: {
        existing: {cash: 1234, positions: [], trades: [], research: []},
        future: {cash: 0, positions: [], trades: [], research: []},
        paper: {cash: 3000, positions: [], trades: [], research: []}
      }};
      await page.addInitScript(([key, value]) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(value));
      }, [key, privateFixture]);
      await page.goto('https://127.0.0.1:' + server.address().port);
      assert.equal(await page.locator('#dashboard button').count(), 9);
      assert.equal(downloads.length, 0, 'loading the dashboard must not fetch shards');
      await page.locator('#dashboard [data-go=library]').click();
      await page.getByRole('heading', {name:'藏書閣・資料庫總覽'}).waitFor();
      await page.locator('[data-market-history=library] table').waitFor();
      assert.match(await page.locator('[data-market-history=library]').innerText(), /重點研究 10 檔/);
      await page.locator('#dashboard [data-go=equity]').click();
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
      await page.locator('#dashboard [data-go=market]').click();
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
      await page.getByLabel('閱讀模式').selectOption('professional');
      assert.equal(await book.locator('.moy-commentary').first().isVisible(), false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await page.reload();
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await ctx.setOffline(true);
      await page.reload();
      assert.equal(await page.locator('#dashboard button').count(), 9);
      assert.equal(await page.getByLabel('閱讀模式').inputValue(), 'professional');
      assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key), privateFixture);
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('moy-screener-watch-v1'))), ['TWSE:2330']);
      assert.equal(await page.evaluate(key=>localStorage.getItem(key),labKey),labState);
      assert.deepEqual(errors, []);
      console.log('PASS', width, 'catalog, case normalization, lazy partitions, 0050, portfolio comparison, paper, backup, mode, private storage, PWA');
      await ctx.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
