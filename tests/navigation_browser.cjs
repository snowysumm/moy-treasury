const assert = require('node:assert/strict');
const { devices } = require('playwright');

async function testNavigation(browser, base, {mobileOnly = false} = {}) {
  const profiles = [
    ['desktop', {viewport: {width: 1440, height: 900}}],
    ['iPhone 13', devices['iPhone 13']],
    ['iPad portrait', devices['iPad (gen 7)']],
    ['iPad landscape', devices['iPad (gen 7) landscape']]
  ];
  for (const [name, profile] of mobileOnly ? profiles.slice(1) : profiles) {
    const context = await browser.newContext({...profile, ignoreHTTPSErrors:true});
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const routes = page.getByRole('combobox', {name:'目前功能／切換功能'});
      const screener = page.getByRole('heading', {name:'選股研究室'});
      async function assertMarket() {
        await screener.waitFor();
        assert.equal(new URL(page.url()).hash, '#market');
        assert.equal(await routes.inputValue(), 'market');
        assert.equal(await page.locator('#homeBrand').isVisible(), false);
        assert.equal(await page.locator('#dashboard').isVisible(), false);
        const control = await page.getByLabel('代號或名稱', {exact:true}).boundingBox();
        const toolbar = await page.locator('#workspaceNav').boundingBox();
        assert.ok(control.y >= toolbar.y + toolbar.height);
        assert.ok(control.y + control.height < page.viewportSize().height, 'the search input must be on the first screen');
        assert.deepEqual(await page.evaluate(() => [scrollY, document.documentElement.scrollWidth]), [0, page.viewportSize().width]);
      }

      await page.goto(base);
      const tile = page.locator('#dashboard [data-go=market]');
      const home = page.getByRole('button', {name:'首頁'});
      const workstation = page.getByRole('heading', {name:'每日投資研究工作站'});
      await workstation.waitFor();
      await page.evaluate(() => { window.navigationProbe = true; });
      await tile.click();
      await assertMarket();
      const drafts = page.getByLabel('代號或名稱', {exact:true});
      await drafts.fill('2330');
      await page.evaluate(() => window.scrollTo(0, 300));
      await routes.selectOption('library');
      await page.getByRole('heading', {name:'產業知識庫'}).waitFor();
      assert.equal(await page.evaluate(() => scrollY), 0);
      await page.goBack();
      await assertMarket();
      assert.equal(await drafts.inputValue(), '2330');
      await page.goForward();
      await page.getByRole('heading', {name:'產業知識庫'}).waitFor();
      assert.equal(await page.evaluate(() => window.navigationProbe), true);
      await page.reload();
      assert.equal(await routes.inputValue(), 'library');
      await page.locator('#workspaceReading').getByRole('combobox', {name:'閱讀模式'}).selectOption('professional');
      await home.click();
      await workstation.waitFor();
      assert.equal(new URL(page.url()).hash, '');
      assert.equal(await page.locator('#dashboard button:visible').count(), 9);
      assert.equal(await page.locator('#homeBrand').getByLabel('閱讀模式').inputValue(), 'professional');
      await page.goto(base + '#unknown');
      await workstation.waitFor();
      await page.goto(base + '#market');
      await assertMarket();
      await page.reload();
      await assertMarket();
      assert.deepEqual(errors, []);

      if (browser.browserType().name() === 'chromium' && name === 'iPhone 13') {
        const manifest = await page.evaluate(async () => {
          const url = document.querySelector('link[rel=manifest]').href;
          return {url, ...(await (await fetch(url)).json())};
        });
        assert.equal(manifest.display, 'standalone');
        await page.goto(new URL(manifest.start_url, manifest.url).href);
        await workstation.waitFor();
        await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
        await page.reload();
        await page.waitForFunction(() => !!navigator.serviceWorker.controller);
        await context.setOffline(true);
        await tile.click();
        await page.reload();
        await assertMarket();
      }
      console.log('PASS', browser.browserType().name(), name, 'navigation and first-screen layout');
    } finally { await context.close(); }
  }
}
module.exports = { testNavigation };
