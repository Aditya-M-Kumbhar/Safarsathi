import { expect,test } from '@playwright/test';

test('branded startup loader remains responsive and clears on retry',async({page})=>{
  const html=await (await page.request.get('/')).text();
  expect(html).toContain('class="brand-loading brand-loading--splash"');
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  let attempts=0;
  await page.route('**/api/v1/bootstrap',async route=>{
    if (++attempts===1) {
      await pending;
      await route.fulfill({status:503,json:{message:'Temporarily unavailable'}});
    } else await route.fulfill({json:fixture});
  });
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  const splash=page.locator('.brand-loading--splash');
  try {
    await expect(splash).toBeVisible();
    await expect(splash.getByText('Loading RideNSync…')).toBeVisible();
    await expect.poll(()=>splash.locator('img').evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  } finally { release(); }
  await expect(splash).toHaveCount(0);
  await page.getByRole('button',{name:'Try again'}).click();
  await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeVisible();
  await expect(splash).toHaveCount(0);
});

test('RideNSync map-first layout fits desktop, tablet and mobile screens',async({page},testInfo)=>{
  const bootstrap=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...bootstrap,roadPreview:true,
    actor:{id:'10000000-0000-4000-8000-000000000001',name:'Aarav',verified:false},managed:{open:true}}}));
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Find a ride',exact:true})).toBeVisible();
  await page.getByLabel('Search country').selectOption('in');
  // A screenshot can use live public map tiles, or show the honest map loading or retry state.
  await page.getByRole('region',{name:'Journey map'}).getByRole('button',{name:'Zoom in'}).waitFor({timeout:16000}).catch(()=>{});
  await page.evaluate(()=>document.fonts.ready);
  for(const [width,height] of [[1440,900],[768,1024],[390,844]]){
    await page.setViewportSize({width,height});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await expect(page.locator('.brand-wordmark')).toBeVisible();
    await page.waitForTimeout(650);
    await page.screenshot({path:testInfo.outputPath(`ridensync-${width}.png`)});
  }
  const sheet=page.locator('.planner-sheet');
  const handle=page.getByRole('button',{name:'Resize journey panel, half'});
  await handle.click();await expect(sheet).toHaveAttribute('data-level','full');
  await page.getByRole('button',{name:'Resize journey panel, full'}).click();await expect(sheet).toHaveAttribute('data-level','peek');
  await page.getByRole('button',{name:'Resize journey panel, peek'}).click();await expect(sheet).toHaveAttribute('data-level','half');
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.waitForTimeout(250);
  const surface=page.locator('.planner-workspace>.map-panel');
  const surfaceSize=()=>surface.evaluate(element=>({width:element.clientWidth,height:element.clientHeight}));
  const initial=await surfaceSize();
  const handleBox=await handle.boundingBox();
  expect(handleBox).not.toBeNull();
  const canvas=page.locator('.planner-workspace .maplibregl-canvas');
  const initialCanvas=await canvas.count()?await canvas.evaluate(element=>({width:(element as HTMLCanvasElement).width,height:(element as HTMLCanvasElement).height})):null;
  await page.mouse.move(handleBox!.x+handleBox!.width/2,handleBox!.y+handleBox!.height/2);
  await page.mouse.down();
  await page.mouse.move(handleBox!.x+handleBox!.width/2,handleBox!.y-85,{steps:8});
  await expect(sheet).toHaveAttribute('data-dragging','true');
  await expect(sheet).toHaveAttribute('data-level','half');
  expect(await surfaceSize()).toEqual(initial);
  expect(await page.evaluate(()=>window.scrollY)).toBe(0);
  await page.mouse.up();
  await expect(sheet).toHaveAttribute('data-level','full');
  await expect(sheet).not.toHaveAttribute('data-dragging');
  expect(await surfaceSize()).toEqual(initial);
  if(initialCanvas)expect(await canvas.evaluate(element=>({width:(element as HTMLCanvasElement).width,height:(element as HTMLCanvasElement).height}))).toEqual(initialCanvas);
  await expect(page.locator('.site-header').getByRole('link',{name:'Contact us'})).toHaveAttribute('href','mailto:ridensyncofficial@gmail.com');
  await page.setViewportSize({width:320,height:720});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
  const actions=await page.locator('.header-actions').boundingBox();
  expect(actions!.x+actions!.width).toBeLessThanOrEqual(320);
});
