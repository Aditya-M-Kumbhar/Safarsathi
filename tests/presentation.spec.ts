import { expect,test } from '@playwright/test';
import { policyConsentVersion } from '../packages/contracts/policies.ts';

test('Google sign-in requires explicit consent and preserves the return path',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',actor:null}}));
  const requests:URL[]=[];
  await page.route('**/api/v1/auth/google/start?*',route=>{
    requests.push(new URL(route.request().url()));
    return route.fulfill({contentType:'text/html',body:'Sign-in provider preview'});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto('/auth?next=%2Fmy-rides');
  const button=page.getByRole('button',{name:'Continue with Google'});
  const checkbox=page.getByRole('checkbox',{name:/I agree to the Terms of Service/});
  await expect(button).toBeDisabled();
  await expect(checkbox).not.toBeChecked();
  await expect(page.locator('.auth-consent').getByRole('link',{name:'Terms of Service'})).toHaveAttribute('href','/terms');
  await expect(page.locator('.auth-consent').getByRole('link',{name:'Privacy Policy'})).toHaveAttribute('href','/privacy');
  await checkbox.check();
  await expect(button).toBeEnabled();
  await checkbox.uncheck();
  await expect(button).toBeDisabled();
  expect(requests).toHaveLength(0);
  await checkbox.check();
  await button.click();
  await expect(page.getByText('Sign-in provider preview')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].searchParams.get('consent')).toBe(policyConsentVersion);
  expect(requests[0].searchParams.get('next')).toBe('/my-rides');
});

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
    for(const [width,height,logoWidth] of [[390,844,144],[768,1024,184.32],[1440,900,216]]){
      await page.setViewportSize({width,height});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      expect((await splash.locator('img').boundingBox())!.width).toBeCloseTo(logoWidth,0);
    }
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
