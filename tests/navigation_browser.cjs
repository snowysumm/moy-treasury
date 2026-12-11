const {chromium,webkit,devices}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const https=require('node:https');
const http=require('node:http');
const path=require('node:path');

const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.gz':'application/gzip','.webmanifest':'application/manifest+json','.png':'image/png'};
function server(root, tls=true) {
  const prefix=path.resolve(root);
  const serve=(req,res)=>{
    const url=new URL(req.url,'https://localhost');
    const file=path.resolve(prefix,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(!file.startsWith(prefix+path.sep)||!fs.existsSync(file)){
      res.writeHead(404);res.end();return;
    }
    res.writeHead(200,{'content-type':mime[path.extname(file)]??'application/octet-stream'});
    fs.createReadStream(file).pipe(res);
  };
  return tls?https.createServer({key:fs.readFileSync(process.env.TEST_KEY),cert:fs.readFileSync(process.env.TEST_CERT)},serve)
    :http.createServer(serve);
}
async function listen(s,tls=true){
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  return (tls?'https':'http')+'://127.0.0.1:'+s.address().port+'/';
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
    page.setDefaultTimeout(12000);
    page.setDefaultNavigationTimeout(15000);
    page.on('pageerror',err=>errors.push(err.message));
    const market=page.locator('#view-market');
    const screener=market.getByRole('heading',{name:'選股研究室',exact:true});
    if(layout.touch){
      await page.goto(after+'#journal');
      await page.locator('#view-journal').getByRole('heading',{name:'研究筆記',exact:true}).waitFor();
      assert.equal(await page.locator('#dashboard').isVisible(),false);
    }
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
    if(!layout.touch){
      await page.reload();
      assert.equal(await page.evaluate(()=>globalThis.navigationOnly),undefined);
      await page.locator('#view-journal').getByRole('heading',{name:'研究筆記',exact:true}).waitFor();
    }
    assert.equal(await page.getByLabel('閱讀模式').inputValue(),'professional');
    await page.getByRole('button',{name:'返回首頁'}).click();
    await page.locator('main > header').waitFor();
    assert.equal(new URL(page.url()).hash,'');
    assert.equal(await page.locator('#dashboard').isVisible(),true);
    assert.equal(await page.getByLabel('閱讀模式').inputValue(),'professional');
    assert.deepEqual(errors,[]);
    console.log('NAV PASS',layout.name,'heading y',previousY,'→',nextY);
    if(layout.touch)return;
    const reopened=page;
    for(const route of ['portfolio','equity','forecast','strategy','library','performance','data']){
      await reopened.evaluate(key=>location.hash=key,route);
      const view=reopened.locator('#view-'+route);
      await view.waitFor();
      const usable=view.locator('h2:visible').first();
      await usable.waitFor();
      assert.equal(await firstScreen(reopened,usable),true,route);
      assert.equal(await reopened.locator('#dashboard').isVisible(),false);
    }
    await reopened.evaluate(()=>location.hash='unrecognized');
    await reopened.locator('#dashboard').waitFor();
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
async function offline(browser, base){
  const ctx=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
  try{
    const page=await ctx.newPage();
    await page.goto(base+'#market');
    await page.waitForFunction(()=>navigator.serviceWorker.getRegistration().then(reg=>Boolean(reg?.active)),null,{timeout:15000});
    await page.reload();
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    const manifest=await page.evaluate(()=>fetch('./manifest.webmanifest').then(r=>r.json()));
    assert.equal(manifest.display,'standalone');
    const start=new URL(manifest.start_url,base);
    await ctx.setOffline(true);
    await page.reload();
    await page.locator('#view-market').getByRole('heading',{name:'選股研究室',exact:true}).waitFor();
    await page.goto('about:blank');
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
  const mobileBefore=server('baseline/site',false), mobileAfter=server('site',false);
  // Keep responsive WebKit coverage separate from self-signed TLS and the PWA service-worker test.
  const [before,after,mBefore,mAfter]=await Promise.all([listen(beforeServer),listen(afterServer),
    listen(mobileBefore,false),listen(mobileAfter,false)]);
  const desktop=await chromium.launch({args:['--ignore-certificate-errors']}), mobile=await webkit.launch();
  try{
    const phone={name:'iphone',touch:true,options:devices['iPhone 13']};
    const portrait={name:'ipad-portrait',touch:true,options:devices['iPad Pro 11']};
    const landscape={name:'ipad-landscape',touch:true,options:devices['iPad Pro 11 landscape']};
    const results=await Promise.allSettled([
      verify(desktop,{name:'desktop',options:{viewport:{width:1280,height:820}}},before,after),
      verify(mobile,phone,mBefore,mAfter),verify(mobile,portrait,mBefore,mAfter),
      verify(mobile,landscape,mBefore,mAfter),offline(desktop,after)
    ]);
    for(const result of results)if(result.status==='rejected')console.error(result.reason);
    if(results.some(r=>r.status==='rejected'))process.exitCode=1;
  }finally{
    await Promise.all([desktop.close(),mobile.close()]);
    for(const s of [beforeServer,afterServer,mobileBefore,mobileAfter]){s.closeAllConnections();s.close();}
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
