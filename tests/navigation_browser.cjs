const {chromium,webkit,devices}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const https=require('node:https');
const path=require('node:path');

const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.gz':'application/gzip','.webmanifest':'application/manifest+json','.png':'image/png'};
function server(root) {
  const prefix=path.resolve(root);
  return https.createServer({key:fs.readFileSync(process.env.TEST_KEY),cert:fs.readFileSync(process.env.TEST_CERT)},(req,res)=>{
    const url=new URL(req.url,'https://localhost');
    const file=path.resolve(prefix,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(!file.startsWith(prefix+path.sep)||!fs.existsSync(file)){
      res.writeHead(404);res.end();return;
    }
    res.writeHead(200,{'content-type':mime[path.extname(file)]??'application/octet-stream'});
    fs.createReadStream(file).pipe(res);
  });
}
async function listen(s){
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  return 'https://127.0.0.1:'+s.address().port+'/';
}
const firstScreen=(page,heading)=>heading.evaluate(el=>{
  const {top,bottom}=el.getBoundingClientRect();
  return top>=0 && bottom < innerHeight && window.scrollY===0;
});
const snaps=path.resolve('navigation-screenshots');
const file=(name,version)=>path.join(snaps,name+'-'+version+'.png');

async function verify(browser, layout, before, after){
  const context=await browser.newContext({...layout.options,ignoreHTTPSErrors:true});
  try{
    const page=await context.newPage(), errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    const market=page.locator('#view-market');
    const screener=market.getByRole('heading',{name:'選股研究室',exact:true});
    await page.goto(before);
    await page.locator('#dashboard [data-go=market]').click();
    await screener.waitFor();
    assert.equal(await page.locator('main > header').isVisible(),true);
    assert.equal(await page.locator('#dashboard').isVisible(),true);
    const previousY=(await screener.boundingBox()).y;
    await page.screenshot({path:file(layout.name,'before')});
    await page.goto(after);
    assert.equal(await page.locator('#dashboard button').count(),9);
    await page.getByRole('heading',{name:'每日投資研究工作站'}).waitFor();
    if(layout.name==='iphone') await page.screenshot({path:file(layout.name,'home')});
    const identity=await page.evaluate(()=>globalThis.navigationOnly=crypto.randomUUID());
    await page.locator('#dashboard [data-go=market]').click();
    await screener.waitFor();
    await page.locator('#workbench-nav').waitFor();
    assert.equal(await page.locator('main > header').isVisible(),false);
    assert.equal(await page.locator('#dashboard').isVisible(),false);
    assert.equal(await firstScreen(page,screener),true);
    assert.equal(await firstScreen(page,market.locator('.stock-screener').getByLabel('代號或名稱',{exact:true})),true);
    const nextY=(await screener.boundingBox()).y;
    assert.ok(nextY+100<previousY);
    assert.equal(new URL(page.url()).hash,'#market');
    assert.equal(await page.locator('#workbench-current').textContent(),'市場分析');
    assert.equal(await page.locator('#workbench-switch').inputValue(),'market');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),true);
    await page.screenshot({path:file(layout.name,'after')});

    // Going deep never replaces the document. Forward/back events use the same render path.
    await page.getByLabel('閱讀模式').selectOption('professional');
    await market.evaluate(el=>{el.style.minHeight='1400px';window.scrollTo(0,500);});
    assert.ok(await page.evaluate(()=>window.scrollY>0));
    await page.getByLabel('快速切換功能').evaluate(select=>{
      select.value='journal';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await page.locator('#view-journal').getByRole('heading',{name:'研究筆記',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.scrollY),0);
    await page.goBack();
    await screener.waitFor();
    assert.equal(await firstScreen(page,screener),true);
    await page.goForward();
    await page.locator('#view-journal').getByRole('heading',{name:'研究筆記',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>globalThis.navigationOnly),identity);
    await page.reload({waitUntil:'commit'});
    await page.waitForFunction(()=>globalThis.navigationOnly===undefined);
    await page.locator('#view-journal').getByRole('heading',{name:'研究筆記',exact:true}).waitFor();
    assert.equal(await page.getByLabel('閱讀模式').inputValue(),'professional');
    await page.getByRole('button',{name:'返回首頁'}).click();
    await page.locator('main > header').waitFor();
    assert.equal(new URL(page.url()).hash,'');
    assert.equal(await page.locator('#dashboard').isVisible(),true);
    assert.equal(await page.getByLabel('閱讀模式').inputValue(),'professional');

    for(const route of ['portfolio','equity','forecast','strategy','library','performance','data']){
      await page.goto(after+'#'+route);
      const view=page.locator('#view-'+route);
      await view.waitFor();
      const usable=view.locator('h2:visible').first();
      await usable.waitFor();
      assert.equal(await firstScreen(page,usable),true,route);
      assert.equal(await page.locator('#dashboard').isVisible(),false);
    }
    await page.goto(after+'#unrecognized');
    await page.locator('#dashboard').waitFor();
    assert.deepEqual(errors,[]);
    console.log('NAV PASS',layout.name,'heading y',previousY,'→',nextY);
  }finally{await context.close();}
}
async function offline(browser, base){
  const ctx=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
  try{
    const page=await ctx.newPage();
    await page.goto(base+'#market');
    await page.evaluate(()=>navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    const manifest=await page.evaluate(()=>fetch('./manifest.webmanifest').then(r=>r.json()));
    assert.equal(manifest.display,'standalone');
    const start=new URL(manifest.start_url,base);
    await ctx.setOffline(true);
    await page.reload();
    await page.locator('#view-market').getByRole('heading',{name:'選股研究室',exact:true}).waitFor();
    await page.goto(start.href);
    await page.getByRole('heading',{name:'每日投資研究工作站'}).waitFor();
    await page.locator('#dashboard [data-go=journal]').click();
    await page.locator('#view-journal').getByRole('heading',{name:'研究筆記',exact:true}).waitFor();
    console.log('NAV PASS offline PWA shell and manifest entry');
  }finally{await ctx.close();}
}
(async()=>{
  fs.mkdirSync(snaps,{recursive:true});
  const beforeServer=server('baseline/site'), afterServer=server('site');
  const [before,after]=await Promise.all([listen(beforeServer),listen(afterServer)]);
  const desktop=await chromium.launch(), mobile=await webkit.launch();
  try{
    await verify(desktop,{name:'desktop',options:{viewport:{width:1280,height:820}}},before,after);
    await verify(mobile,{name:'iphone',options:devices['iPhone 13']},before,after);
    await verify(mobile,{name:'ipad-portrait',options:{...devices['iPad Pro 11'],viewport:{width:834,height:1194}}},before,after);
    await verify(mobile,{name:'ipad-landscape',options:{...devices['iPad Pro 11 landscape'],viewport:{width:1194,height:834}}},before,after);
    await offline(desktop,after);
  }finally{
    await Promise.all([desktop.close(),mobile.close()]);
    beforeServer.close();afterServer.close();
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
